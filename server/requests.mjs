import { randomUUID } from 'node:crypto'

export const requestSchema = `
  -- Keep decision history even after the original document has been purged.
  CREATE TABLE IF NOT EXISTS permission_requests(
    id text PRIMARY KEY, space text NOT NULL REFERENCES spaces,
    applicant text NOT NULL REFERENCES users, source text NOT NULL, target text NOT NULL,
    folder boolean NOT NULL, original_path text NOT NULL,
    level text NOT NULL CHECK(level IN ('viewer','editor')), reason text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled','invalid')),
    reviewer text REFERENCES users, note text NOT NULL DEFAULT '', seen boolean NOT NULL DEFAULT true,
    created bigint NOT NULL, changed bigint NOT NULL);
  ALTER TABLE permission_requests ADD COLUMN IF NOT EXISTS prior text;
  ALTER TABLE permission_requests ADD COLUMN IF NOT EXISTS hours integer NOT NULL DEFAULT 0;
  ALTER TABLE permission_requests ADD COLUMN IF NOT EXISTS prior_temporary text;
  CREATE UNIQUE INDEX IF NOT EXISTS request_target_pending ON permission_requests(space,applicant,target) WHERE status='pending';
  CREATE UNIQUE INDEX IF NOT EXISTS request_source_pending ON permission_requests(space,applicant,source) WHERE status='pending';
  CREATE INDEX IF NOT EXISTS request_queue ON permission_requests(space,status,changed DESC);
  CREATE INDEX IF NOT EXISTS request_history ON permission_requests(applicant,space,changed DESC);
  CREATE INDEX IF NOT EXISTS request_unread ON permission_requests(applicant,space) WHERE NOT seen;
  CREATE OR REPLACE FUNCTION cloud_request_target(base text,uid text,limits text[],wanted text)
    RETURNS text LANGUAGE sql STABLE AS $$
      SELECT fid FROM cloud_grants(uid,limits)
      WHERE (base='editor' OR (base='viewer' AND wanted='viewer'))
        AND (level IS NULL OR level='deny' OR (wanted='editor' AND level='viewer'))
      ORDER BY array_position(limits,fid) LIMIT 1
    $$;
`
export const requestActions = new Set([
  'requestInfo',
  'requestAccess',
  'requestNotices',
  'accessRequests',
  'readRequests',
  'cancelRequest',
  'reviewRequest',
  'batchReview',
])

export function requestService({ temporary, check, get, all, run, teams, membership }) {
  function message(value = '') {
    check(
      typeof value === 'string' && value.length <= 500 && !value.includes('\0'),
      '请填写不超过 500 字的说明',
      400,
    )
    return value.trim()
  }
  // Revalidate in the same transaction as a change to the tree, membership or ACLs.
  async function invalidate(spaces) {
    const invalid = await all(
      `UPDATE permission_requests r SET status='invalid',changed=$1,seen=false,note='文件路径、权限范围或成员状态已变化，请重新打开链接。'
      WHERE r.space=ANY($2::text[]) AND status='pending' AND NOT EXISTS (
        SELECT 1 FROM cloud_docs d JOIN members m ON m.space=d.space AND m.user_id=r.applicant
        WHERE d.id=r.source AND d.space=r.space AND d.deleted IS NULL AND d.archived IS NULL
        AND cloud_folder_path(d.id)=r.original_path
        AND r.prior_temporary IS NOT DISTINCT FROM (SELECT id FROM cloud_temporary WHERE target=r.target AND kind='person' AND subject=r.applicant)
        AND r.prior IS NOT DISTINCT FROM (SELECT level FROM folder_rules WHERE folder=r.target AND user_id=r.applicant)
        AND cloud_request_target(m.role,m.user_id,d.limits,r.level)=r.target) RETURNING r.id`,
      Date.now(),
      spaces,
    )
    if (invalid.length)
      await run(
        `INSERT INTO team_events(space,actor,kind,detail,created)
      SELECT r.space,NULL,'申请失效',u.name||' · '||r.original_path||' · '||left(r.id,8),$2
      FROM permission_requests r JOIN users u ON u.id=r.applicant WHERE r.id=ANY($1::text[])`,
        invalid.map((r) => r.id),
        Date.now(),
      )
  }
  async function options(user, id) {
    const doc = check(
      await get(
        `SELECT d.space,s.name team,d.path IS NULL folder,
      cloud_request_target(m.role,$2,d.limits,'viewer') viewer,
      cloud_request_target(m.role,$2,d.limits,'editor') editor
      FROM cloud_docs d JOIN members m ON m.space=d.space AND m.user_id=$2
      JOIN spaces s ON s.id=m.space WHERE d.id=$1 AND d.deleted IS NULL AND d.archived IS NULL
      AND s.personal=0 AND m.role IN ('viewer','editor','admin','owner')`,
        id,
        user,
      ),
      '文件不存在或你没有访问权限',
      404,
    )
    const choices = ['viewer', 'editor']
      .filter((level) => doc[level])
      .map((level) => ({
        level,
        target: doc[level],
        ancestor: doc[level] !== id,
        folder: doc.folder || doc[level] !== id,
      }))
    return { space: doc.space, team: doc.team, choices }
  }
  async function act(user, a) {
    const { op, id, space } = a
    if (op === 'requestNotices')
      return all(
        `SELECT s.id space,s.name,
      count(*) FILTER(WHERE r.status='pending' AND m.role IN ('admin','owner'))::int pending,
      count(*) FILTER(WHERE NOT r.seen AND r.applicant=$1)::int unread
      FROM permission_requests r JOIN members m ON m.space=r.space AND m.user_id=$1
      JOIN spaces s ON s.id=m.space WHERE (r.status='pending' AND m.role IN ('admin','owner')) OR (NOT r.seen AND r.applicant=$1)
      GROUP BY s.id,s.name ORDER BY s.name`,
        user,
      )
    await teams.account(user)
    if (op === 'requestInfo' || op === 'requestAccess') {
      const info = await options(user, id)
      const pending = await get(
        `SELECT id,level,folder,hours FROM permission_requests WHERE space=$1 AND applicant=$2
        AND status='pending' AND (source=$3 OR target=ANY($4::text[])) ORDER BY created LIMIT 1`,
        info.space,
        user,
        id,
        info.choices.map((c) => c.target),
      )
      if (op === 'requestInfo') return { ...info, pending }
      check(!pending, '已有待审批申请，请勿重复提交', 409)
      const choice = check(
        info.choices.find((c) => c.level === a.level && c.target === a.target),
        '申请范围已变化，请重新打开链接',
        409,
      )
      const request = randomUUID(),
        time = Date.now()
      await run(
        `INSERT INTO permission_requests(id,space,applicant,source,target,folder,level,reason,created,changed,original_path,prior,hours,prior_temporary)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,cloud_folder_path($4),(SELECT level FROM folder_rules WHERE folder=$5 AND user_id=$3),$10,
          (SELECT id FROM cloud_temporary WHERE target=$5 AND kind='person' AND subject=$3))`,
        request,
        info.space,
        user,
        id,
        choice.target,
        choice.folder,
        choice.level,
        message(a.reason),
        time,
        temporary.duration(a.hours),
      )
      await log(info.space, user, '申请权限', request)
      return { id: request }
    }
    const self = check(await membership(user, space))
    check(!self.personal)
    const manage = ['owner', 'admin'].includes(self.role)
    if (op === 'readRequests') {
      check(
        Array.isArray(a.ids) && a.ids.length <= 20 && a.ids.every((x) => typeof x === 'string'),
        '无效的申请',
        400,
      )
      return run(
        'UPDATE permission_requests SET seen=true WHERE applicant=$1 AND space=$2 AND id=ANY($3::text[]) AND NOT seen',
        user,
        space,
        a.ids,
      )
    }
    if (op === 'accessRequests') {
      const mine = a.tab === 'mine'
      check(mine || (manage && ['pending', 'reviewed'].includes(a.tab)))
      const filter = mine
        ? 'r.applicant=$2'
        : a.tab === 'pending'
          ? "r.status='pending'"
          : "r.status<>'pending'"
      const rows = await all(
        `SELECT r.id,r.source,r.target<>r.source ancestor,r.folder,r.reason,r.level,r.created::float8,r.changed::float8,r.status,r.note,r.seen,r.hours,t.expires::float8,t.ending,t.ended::float8,r.prior_temporary IS NOT NULL replacing,
        CASE WHEN $4 THEN u.name END applicant,CASE WHEN $4 THEN u.account END account,v.name reviewer,
        CASE WHEN $4 THEN r.original_path END original,CASE WHEN $4 THEN r.prior END prior,
        CASE WHEN $4 AND d.space=r.space THEN cloud_folder_path(r.target)
          WHEN d.deleted IS NULL AND cloud_role($5,$2,d.limits) IS NOT NULL THEN d.name END title
        FROM permission_requests r JOIN users u ON u.id=r.applicant LEFT JOIN users v ON v.id=r.reviewer
        LEFT JOIN temporary_permissions t ON t.request_id=r.id
        LEFT JOIN cloud_docs d ON d.id=r.source AND d.space=r.space
        WHERE r.space=$1 AND ` +
          filter +
          ` ORDER BY coalesce(t.ended,r.changed) DESC,r.id LIMIT 21 OFFSET $3`,
        space,
        user,
        Math.max(0, Number(a.page) | 0) * 20,
        !mine,
        self.role,
      )
      return { rows: rows.slice(0, 20), more: rows.length > 20 }
    }
    if (op === 'batchReview') {
      check(manage && !self.archived)
      const ids = a.ids
      check(
        Array.isArray(ids) &&
          ids.length > 0 &&
          ids.length <= 20 &&
          new Set(ids).size === ids.length &&
          ids.every((x) => typeof x === 'string'),
        '请选择 1 到 20 条不同的申请',
        400,
      )
      const batch = randomUUID().slice(0, 8)
      for (const id of ids) await decide(user, { ...a, op: 'reviewRequest', id }, self, manage, batch)
      await teams.event(
        space,
        user,
        a.approve ? '批量批准' : '批量拒绝',
        batch + ' · ' + ids.length + ' 条申请 · ' + ids.map((id) => id.slice(0, 8)).join('、'),
      )
      return ids.length
    }
    return decide(user, a, self, manage)
  }
  async function decide(user, a, self, manage, batch) {
    const { id, space, op } = a
    const row = check(await get('SELECT * FROM permission_requests WHERE id=$1 AND space=$2', id, space))
    const cancel = op === 'cancelRequest'
    check(cancel ? row.applicant === user : manage && row.applicant !== user)
    check(row.status === 'pending' && !self.archived, '申请已处理或已失效', 409)
    check(cancel || typeof a.approve === 'boolean', '请选择审批结果', 400)
    const status = cancel ? 'cancelled' : a.approve ? 'approved' : 'rejected'
    const note = cancel ? '' : message(a.note)
    let hours
    if (status === 'approved') {
      hours = temporary.duration(a.hours === undefined ? row.hours : a.hours)
      check(!row.hours || (hours > 0 && hours <= row.hours), '不能批准超过申请时长的权限', 400)
      const info = await options(row.applicant, row.source)
      check(
        info.space === space &&
          info.choices.some((c) => c.level === row.level && c.target === row.target) &&
          (
            await get(
              `SELECT cloud_folder_path($1)=$2 AND
             $3::text IS NOT DISTINCT FROM (SELECT level FROM folder_rules WHERE folder=$4 AND user_id=$5) AND
             $6::text IS NOT DISTINCT FROM (SELECT id FROM cloud_temporary WHERE target=$4 AND subject=$5 AND kind='person') valid`,
              row.source,
              row.original_path,
              row.prior,
              row.target,
              row.applicant,
              row.prior_temporary,
            )
          ).valid,
        '权限已变化，请刷新',
        409,
      )
      await temporary.approve(user, row, hours)
      if (row.folder) await run('UPDATE docs SET version=version+1 WHERE id=$1', row.target)
    }
    await run(
      `UPDATE permission_requests SET status=$1,changed=$2,reviewer=$3,note=$4,seen=$5 WHERE id=$6`,
      status,
      Date.now(),
      cancel ? null : user,
      note,
      cancel,
      id,
    )
    await log(space, user, cancel ? '撤回申请' : a.approve ? '批准申请' : '拒绝申请', id, batch, hours)
  }
  async function log(space, user, kind, id, batch, hours) {
    const row = await get(
      `SELECT u.name,u.account,cloud_folder_path(r.target) path,r.level,r.hours,r.reason,r.note FROM permission_requests r JOIN users u ON u.id=r.applicant WHERE r.id=$1`,
      id,
    )
    await teams.event(
      space,
      user,
      kind,
      row.name +
        '（' +
        row.account +
        '）' +
        ' · ' +
        (row.level === 'viewer' ? '只读' : '可编辑') +
        ' · ' +
        row.path +
        ' · ' +
        id.slice(0, 8) +
        ' · ' +
        ((hours ?? row.hours) ? (hours ?? row.hours) + ' 小时' : '长期') +
        (batch ? ' · 批次 ' + batch : '') +
        (row.reason ? ' · 理由 ' + row.reason : '') +
        (row.note ? ' · 意见 ' + row.note : ''),
    )
  }
  return { act, invalidate }
}
