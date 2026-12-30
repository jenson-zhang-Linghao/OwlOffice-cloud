import { randomUUID } from 'node:crypto'

// Keep the standing ACL intact. History survives removal of a member, unit or document.
export const temporarySchema = `
  CREATE TABLE IF NOT EXISTS temporary_permissions(
    id text PRIMARY KEY,space text NOT NULL REFERENCES spaces,target text NOT NULL,
    kind text NOT NULL CHECK(kind IN ('person','dept','group')),subject text NOT NULL,
    label text NOT NULL,location text NOT NULL,level text NOT NULL CHECK(level IN ('viewer','editor')),
    descendants boolean NOT NULL,issuer text NOT NULL REFERENCES users,request_id text UNIQUE,
    created bigint NOT NULL,expires bigint NOT NULL,ended bigint,ended_by text REFERENCES users,ending text);
  CREATE UNIQUE INDEX IF NOT EXISTS temporary_current ON temporary_permissions(target,kind,subject) WHERE ended IS NULL;
  CREATE INDEX IF NOT EXISTS temporary_expiry ON temporary_permissions(expires) WHERE ended IS NULL;
  CREATE INDEX IF NOT EXISTS temporary_team ON temporary_permissions(space,created DESC);
  CREATE OR REPLACE FUNCTION cloud_permission_now() RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint
  $$;
  CREATE OR REPLACE VIEW cloud_temporary AS SELECT * FROM temporary_permissions
    WHERE ended IS NULL AND expires>cloud_permission_now();
`
const hoursAllowed = [0, 1, 24, 168, 720]
const kinds = { person: '成员', dept: '部门', group: '成员组' }
const eventGroups = {
  grant: ['文件权限', '文件夹权限', '临时授权', '撤销临时权限', '权限到期', '替换临时权限', '临时权限失效'],
  review: ['申请权限', '撤回申请', '批准申请', '拒绝申请', '批量批准', '批量拒绝', '申请失效'],
  team: [
    '加入团队',
    '调整权限',
    '批量调权',
    '组织调整',
    '移除成员',
    '退出团队',
    '接受转让',
    '归档团队',
    '恢复团队',
    '移动文件',
    '彻底删除',
  ],
  share: ['创建分享', '撤销分享', '分享策略'],
}
function describe(r) {
  return (
    kinds[r.kind] +
    '「' +
    r.label +
    '」' +
    (r.descendants ? '（含下级）' : '') +
    ' · ' +
    r.location +
    ' · ' +
    (r.level === 'editor' ? '可编辑' : '只读') +
    ' · ' +
    new Date(Number(r.expires)).toISOString() +
    ' 到期' +
    (r.request_id ? ' · 申请 ' + r.request_id.slice(0, 8) : '')
  )
}
export function temporaryService({ check, all, get, run, teams, membership }) {
  function duration(hours = 0) {
    check(hoursAllowed.includes(hours), '授权期限无效', 400)
    return hours
  }
  async function end(ids, actor, reason) {
    if (!ids.length) return []
    const rows = await all(
      `UPDATE temporary_permissions SET
      ended=least(expires,cloud_permission_now()),ended_by=CASE WHEN expires>cloud_permission_now() THEN $2 END,
      ending=CASE WHEN expires<=cloud_permission_now() THEN '权限到期' ELSE $3 END
      WHERE id=ANY($1::text[]) AND ended IS NULL RETURNING *`,
      ids,
      actor,
      reason,
    )
    for (const row of rows) await teams.event(row.space, row.ended_by, row.ending, describe(row))
    if (rows.some((r) => r.request_id))
      await run(
        `UPDATE permission_requests SET seen=false WHERE id=ANY($1::text[])`,
        rows.map((r) => r.request_id).filter(Boolean),
      )
    return rows
  }
  async function expire() {
    const due = await all(
      'SELECT id FROM temporary_permissions WHERE ended IS NULL AND expires<=cloud_permission_now()',
    )
    return [
      ...new Set(
        (
          await end(
            due.map((r) => r.id),
            null,
            '权限到期',
          )
        ).map((r) => r.space),
      ),
    ]
  }
  async function cleanup(spaces, actor) {
    const orphaned = await all(
      `SELECT t.id FROM temporary_permissions t
      LEFT JOIN docs d ON d.id=t.target AND d.space=t.space
      WHERE t.ended IS NULL AND t.space=ANY($1::text[]) AND
        (d.id IS NULL OR d.deleted IS NOT NULL OR NOT d.limited OR
         CASE WHEN t.kind='person' THEN NOT EXISTS (SELECT 1 FROM members m WHERE m.space=t.space AND m.user_id=t.subject)
         ELSE NOT EXISTS (SELECT 1 FROM team_units u WHERE u.space=t.space AND u.id=t.subject) END)`,
      spaces,
    )
    await end(
      orphaned.map((r) => r.id),
      actor,
      '临时权限失效',
    )
  }
  async function current(id) {
    return all(
      `SELECT id,kind,subject,level,descendants,expires::float8 FROM cloud_temporary WHERE target=$1 ORDER BY id`,
      id,
    )
  }
  async function issue(user, space, target, kind, rule, request = null) {
    const hours = duration(rule.hours)
    check(hours && ['editor', 'viewer'].includes(rule.level), '临时授权需选择只读或可编辑', 400)
    const row = await get(
      `INSERT INTO temporary_permissions
      (id,space,target,kind,subject,label,location,level,descendants,issuer,request_id,created,expires)
      VALUES($1,$2,$3,$4,$5,CASE WHEN $4='person' THEN (SELECT name||'（'||coalesce(account,left(id,8))||'）' FROM users WHERE id=$5)
        ELSE cloud_unit_path($5) END,cloud_folder_path($3),$6,$7,$8,$9,cloud_permission_now(),cloud_permission_now()+$10::bigint) RETURNING *`,
      randomUUID(),
      space,
      target,
      kind,
      rule.id,
      rule.level,
      !!rule.descendants,
      user,
      request,
      hours * 3600000,
    )
    await teams.event(space, user, '临时授权', describe(row))
  }
  async function replace(user, space, target, next, keep = []) {
    const old = await all(
      `SELECT id FROM temporary_permissions WHERE target=$1 AND ended IS NULL AND NOT(id=ANY($2::text[]))`,
      target,
      keep,
    )
    await end(
      old.map((r) => r.id),
      user,
      '替换临时权限',
    )
    for (const { kind, rule } of next) await issue(user, space, target, kind, rule)
  }
  async function approve(user, row, hours) {
    const old = await all(
      "SELECT id FROM temporary_permissions WHERE target=$1 AND subject=$2 AND kind='person' AND ended IS NULL",
      row.target,
      row.applicant,
    )
    await end(
      old.map((r) => r.id),
      user,
      '替换临时权限',
    )
    if (hours)
      await issue(
        user,
        row.space,
        row.target,
        'person',
        { id: row.applicant, level: row.level, hours },
        row.id,
      )
    else
      await run(
        `INSERT INTO folder_rules(folder,user_id,level) VALUES($1,$2,$3)
        ON CONFLICT(folder,user_id) DO UPDATE SET level=excluded.level`,
        row.target,
        row.applicant,
        row.level,
      )
  }
  async function audit(user, a) {
    const { space, tab = 'events' } = a
    const self = check(await membership(user, space))
    check(!self.personal && ['owner', 'admin'].includes(self.role))
    if (a.op === 'revokeTemporary') {
      check(!self.archived, '团队已归档，仅可查看', 409)
      await teams.account(user)
      const row = check(
        await get('SELECT id FROM cloud_temporary WHERE space=$1 AND id=$2', space, a.id),
        '临时权限已变化，请刷新',
        409,
      )
      await end([row.id], user, '撤销临时权限')
      return
    }
    const q = String(a.q || '')
        .trim()
        .slice(0, 150),
      offset = Math.max(0, Number(a.page) | 0) * 20
    let rows
    if (tab === 'events') {
      const filter = a.group || 'all'
      check(filter === 'all' || Object.hasOwn(eventGroups, filter), '筛选无效', 400)
      const types = filter === 'all' ? Object.values(eventGroups).flat() : eventGroups[filter]
      check([0, 1, 7, 30, 90].includes(a.days ?? 0), '时间范围无效', 400)
      rows = await all(
        `SELECT e.seq id,e.kind,e.detail,e.created::float8,coalesce(u.name,'系统') actor,u.account
        FROM team_events e LEFT JOIN users u ON u.id=e.actor WHERE e.space=$1 AND e.kind=ANY($2::text[]) AND e.created>=$3
        AND strpos(lower(concat_ws(' ',coalesce(u.name,'系统'),u.account,e.kind,e.detail)),lower($4))>0
        ORDER BY e.seq DESC LIMIT 21 OFFSET $5`,
        space,
        types,
        a.days ? Date.now() - a.days * 86400000 : 0,
        q,
        offset,
      )
    } else {
      check(['active', 'soon', 'ended'].includes(tab), '筛选无效', 400)
      rows = await all(
        `SELECT t.id,t.kind,t.label,t.location,t.level,t.descendants,t.created::float8,t.expires::float8,
        t.ended::float8,t.ending,u.name actor,u.account,v.name closer,t.request_id
        FROM temporary_permissions t JOIN users u ON u.id=t.issuer LEFT JOIN users v ON v.id=t.ended_by
        WHERE t.space=$1 AND (CASE WHEN $2='ended' THEN t.ended IS NOT NULL OR t.expires<=cloud_permission_now()
          ELSE t.ended IS NULL AND t.expires>cloud_permission_now() AND ($2='active' OR t.expires<=cloud_permission_now()+86400000) END)
        AND strpos(lower(concat_ws(' ',t.label,t.location,u.name,u.account,t.request_id)),lower($3))>0
        ORDER BY CASE WHEN $2='ended' THEN -coalesce(t.ended,t.expires) ELSE t.expires END,t.id LIMIT 21 OFFSET $4`,
        space,
        tab,
        q,
        offset,
      )
    }
    return { rows: rows.slice(0, 20), more: rows.length > 20, archived: !!self.archived }
  }
  return { duration, expire, cleanup, current, replace, approve, audit }
}
