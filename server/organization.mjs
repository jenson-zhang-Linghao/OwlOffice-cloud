import { randomUUID, createHash } from 'node:crypto'
import { roleNames } from './teams.mjs'

export const orgSchema = `
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS archived bigint;
CREATE TABLE IF NOT EXISTS team_units (
 id text PRIMARY KEY, space text NOT NULL REFERENCES spaces, kind text NOT NULL CHECK(kind IN ('dept','group')),
 name text NOT NULL, parent text REFERENCES team_units, UNIQUE(space,id));
CREATE UNIQUE INDEX IF NOT EXISTS unit_name ON team_units(space,kind,coalesce(parent,''),lower(name));
ALTER TABLE members ADD COLUMN IF NOT EXISTS department text REFERENCES team_units;
CREATE INDEX IF NOT EXISTS members_dept ON members(space,department);
CREATE TABLE IF NOT EXISTS group_members (
 space text NOT NULL, unit text NOT NULL, user_id text NOT NULL, PRIMARY KEY(unit,user_id),
 FOREIGN KEY(space,unit) REFERENCES team_units(space,id) ON DELETE CASCADE,
 FOREIGN KEY(space,user_id) REFERENCES members(space,user_id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS group_users ON group_members(space,user_id);
ALTER TABLE invites ADD COLUMN IF NOT EXISTS direct_to text REFERENCES users;
ALTER TABLE invites ADD COLUMN IF NOT EXISTS department text REFERENCES team_units ON DELETE SET NULL;
ALTER TABLE invites ADD COLUMN IF NOT EXISTS group_id text REFERENCES team_units ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS direct_invites ON invites(direct_to,space) WHERE status='pending';
`
export const orgActions = new Set([
  'organization',
  'unitSave',
  'unitDelete',
  'batch',
  'importMembers',
  'answerOffer',
  'archive',
  'restoreTeam',
  'usage',
])
// Bind confirmation to the exact server-side preview, including changed permissions and link IDs.
function proof(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function organizationService({ check, get, all, run, name, teams, membership, token, quota }) {
  async function inbox(user) {
    return all(
      `SELECT i.handle id,s.name,u.name issuer,i.role,i.expires::float8,d.name department,g.name group_name
   FROM invites i JOIN spaces s ON s.id=i.space JOIN users u ON u.id=i.issuer
   LEFT JOIN team_units d ON d.id=i.department LEFT JOIN team_units g ON g.id=i.group_id
   WHERE i.direct_to=$1 AND i.status='pending' AND i.expires>$2 AND s.archived IS NULL
   ORDER BY i.changed DESC`,
      user,
      Date.now(),
    )
  }
  async function answer(user, a) {
    const row = check(
      await get(
        `SELECT i.* FROM invites i JOIN spaces s ON s.id=i.space WHERE i.handle=$1 AND i.direct_to=$2 AND i.status='pending' AND i.expires>$3 AND s.archived IS NULL`,
        a.id,
        user,
        Date.now(),
      ),
      '邀请已失效',
      409,
    )
    check(typeof a.accept === 'boolean' && ['editor', 'viewer'].includes(row.role))
    if (a.accept) {
      check(!(await membership(user, row.space)), '已加入团队', 409)
      await run(
        'INSERT INTO members(space,user_id,role,department) VALUES($1,$2,$3,$4)',
        row.space,
        user,
        row.role,
        row.department,
      )
      if (row.group_id)
        await run(
          'INSERT INTO group_members(space,unit,user_id) VALUES($1,$2,$3)',
          row.space,
          row.group_id,
          user,
        )
    }
    await run(
      'UPDATE invites SET status=$1,recipient=$2,changed=$3 WHERE handle=$4',
      a.accept ? 'used' : 'declined',
      user,
      Date.now(),
      row.handle,
    )
    await teams.event(
      row.space,
      user,
      a.accept ? '加入团队' : '拒绝邀请',
      '站内邀请 · ' + roleNames[row.role],
    )
    return a.accept ? row.space : null
  }
  async function usage(space) {
    const stats = await get(
      `SELECT count(*) FILTER(WHERE path IS NOT NULL AND deleted IS NULL)::int files,
    count(*) FILTER(WHERE path IS NULL AND deleted IS NULL)::int folders,
    count(path) FILTER(WHERE deleted IS NOT NULL)::int trashed,
    coalesce(sum(size) FILTER(WHERE deleted IS NOT NULL),0)::float8 trash,
    coalesce(sum(size),0)::float8 used FROM docs WHERE space=$1`,
      space,
    )
    const types = await all(
      `SELECT lower(coalesce(substring(name from '\\.([^.]+)$'),'')) ext,count(*)::int files,sum(size)::float8 bytes
    FROM docs WHERE space=$1 AND path IS NOT NULL AND deleted IS NULL GROUP BY 1 ORDER BY 3 DESC`,
      space,
    )
    const people = await all(
      `SELECT u.id,u.name,count(*)::int files,sum(d.size)::float8 bytes
    FROM docs d JOIN users u ON u.id=d.creator WHERE d.space=$1 AND d.path IS NOT NULL AND d.deleted IS NULL
    GROUP BY u.id ORDER BY 4 DESC,u.id LIMIT 10`,
      space,
    )
    return { ...stats, quota, types, people }
  }
  // Compare real effective access inside the store transaction, including nested restrictions.
  // Preview requests roll back the provisional change before returning.
  async function folderChanges(space, ids, change, preview) {
    const snapshot = () =>
      all(
        `SELECT d.id folder,cloud_folder_path(d.id) name,u.id,u.account,
      cloud_role(m.role,m.user_id,d.limits) role
      FROM cloud_docs d JOIN members m ON m.space=d.space JOIN users u ON u.id=m.user_id
      WHERE d.space=$1 AND d.limited AND d.deleted IS NULL AND m.user_id=ANY($2) AND m.role IN ('editor','viewer')
      ORDER BY d.id,m.user_id`,
        space,
        ids,
      )
    const before = ids.length ? await snapshot() : []
    if (preview) await run('SAVEPOINT org_preview')
    await change()
    const after = before.length ? await snapshot() : []
    if (preview) {
      await run('ROLLBACK TO SAVEPOINT org_preview')
      await run('RELEASE SAVEPOINT org_preview')
    }
    return before.flatMap((r, i) => (r.role === after[i].role ? [] : [{ ...r, after: after[i].role }]))
  }
  async function act(user, a) {
    const { op, space } = a
    if (op === 'answerOffer') {
      await teams.account(user)
      return answer(user, a)
    }
    const self = await membership(user, space)
    check(self && !self.personal && ['owner', 'admin'].includes(self.role))
    const log = (kind, detail) => teams.event(space, user, kind, detail)
    if (op === 'usage') return usage(space)
    if (op === 'organization')
      return all(
        `SELECT t.id,t.kind,t.name,t.parent,
   (SELECT coalesce(json_agg(json_build_object('id',d.id,'name',cloud_folder_path(d.id),'level',fr.level,'expires',fr.expires,'descendants',fr.descendants,'deleted',d.deleted IS NOT NULL) ORDER BY d.name,d.id),'[]') FROM (SELECT folder,unit,level,descendants,NULL::bigint expires FROM folder_unit_rules
      UNION ALL SELECT target,subject,level,descendants,expires FROM cloud_temporary WHERE kind<>'person') fr
      JOIN docs d ON d.id=fr.folder WHERE fr.unit=t.id AND d.space=t.space) folders,CASE WHEN t.kind='dept' THEN
   (SELECT count(*) FROM members WHERE space=t.space AND department=t.id) ELSE (SELECT count(*) FROM group_members WHERE unit=t.id) END::int people
   FROM team_units t WHERE space=$1 ORDER BY t.name,t.id`,
        space,
      )
    await teams.account(user)
    if (op === 'restoreTeam') {
      check(
        self.role === 'owner' && self.archived && self.archived === a.expected,
        '归档状态已变化，请刷新',
        409,
      )
      await run('UPDATE spaces SET archived=NULL WHERE id=$1', space)
      return log('恢复团队', '恢复原有成员与文件及文件夹权限')
    }
    check(!self.archived, '团队已归档，仅可查看', 409)
    const confirm = (state, display) => {
      const hash = proof([space, user, op, state])
      if (a.proof === undefined) return { ...display, proof: hash }
      check(a.proof === hash, '数据已变化，请重新预览', 409)
    }
    if (op === 'archive') {
      check(self.role === 'owner')
      check(!(await get('SELECT 1 FROM transfers WHERE space=$1', space)), '请先完成或撤回所有权交接', 409)
      const links = await all('SELECT share_id FROM cloud_docs WHERE space=$1 AND live ORDER BY id', space)
      const invites = await all(
        "SELECT handle FROM invites WHERE space=$1 AND status='pending' AND expires>$2 ORDER BY handle",
        space,
        Date.now(),
      )
      const pending = await all(
        "SELECT id FROM permission_requests WHERE space=$1 AND status='pending' ORDER BY id",
        space,
      )
      const preview = confirm([links, invites, pending], {
        links: links.length,
        invites: invites.length,
        requests: pending.length,
      })
      if (preview) return preview
      await run('UPDATE spaces SET archived=$2 WHERE id=$1', space, Date.now())
      await run(
        "UPDATE invites SET status='revoked',changed=$2 WHERE space=$1 AND status='pending'",
        space,
        Date.now(),
      )
      await run('UPDATE docs SET share=NULL WHERE space=$1 AND share IS NOT NULL', space)
      return log(
        '归档团队',
        '转为只读，撤销 ' +
          links.length +
          ' 条外链、' +
          invites.length +
          ' 个邀请，失效 ' +
          pending.length +
          ' 条权限申请',
      )
    }
    const unit = async (id, kind) =>
      check(
        await get('SELECT * FROM team_units WHERE id=$1 AND space=$2 AND kind=$3', id, space, kind),
        '部门或成员组已变化',
        409,
      )
    if (op === 'unitSave' || op === 'unitDelete') {
      const { kind, id } = a
      check(['dept', 'group'].includes(kind))
      const label = kind === 'dept' ? '部门' : '成员组'
      const old = id ? await unit(id, kind) : null
      if (old) check(old.name === a.expected && old.parent === a.previous, '组织已变化，请刷新', 409)
      if (op === 'unitDelete') {
        check(old)
        check(
          !(await get(
            "SELECT 1 FROM folder_unit_rules WHERE unit=$1 UNION ALL SELECT 1 FROM cloud_temporary WHERE subject=$1 AND kind<>'person'",
            id,
          )),
          '请先解除该组织的文件及文件夹授权，包括回收站中的授权',
          409,
        )
        check(
          !(await get(
            `SELECT 1 FROM team_units WHERE parent=$1 UNION ALL SELECT 1 FROM members WHERE department=$1
        UNION ALL SELECT 1 FROM group_members WHERE unit=$1 UNION ALL SELECT 1 FROM invites WHERE (department=$1 OR group_id=$1)
        AND status='pending' AND expires>$2 LIMIT 1`,
            id,
            Date.now(),
          )),
          '请先移出成员、子部门并处理待确认邀请',
          409,
        )
        await run('DELETE FROM team_units WHERE id=$1', id)
        return log('组织调整', '删除' + label + ' · ' + old.name)
      }
      const title = name(a.name),
        parent = a.parent || null
      check(title.length <= 40, '名称不能超过 40 字', 400)
      if (parent) {
        check(kind === 'dept')
        await unit(parent, 'dept')
        if (old)
          check(
            !(await get(
              `WITH RECURSIVE tree AS (SELECT id FROM team_units WHERE id=$1 UNION ALL SELECT t.id FROM team_units t JOIN tree ON tree.id=t.parent) SELECT 1 FROM tree WHERE id=$2`,
              id,
              parent,
            )),
            '上级部门不能是自身或下级',
            400,
          )
      }
      check(
        !(await get(
          `SELECT 1 FROM team_units WHERE space=$1 AND kind=$2 AND parent IS NOT DISTINCT FROM $3 AND lower(name)=lower($4) AND id<>$5`,
          space,
          kind,
          parent,
          title,
          id || '',
        )),
        '同级名称已存在',
        409,
      )
      const key = id || randomUUID()
      if (old) {
        const change = () => run('UPDATE team_units SET name=$2,parent=$3 WHERE id=$1', id, title, parent)
        if (old.parent !== parent) {
          const members = await all(
            `WITH RECURSIVE tree AS (SELECT id FROM team_units WHERE id=$1 UNION ALL SELECT t.id FROM team_units t JOIN tree ON tree.id=t.parent)
          SELECT user_id FROM members WHERE space=$2 AND department IN (SELECT id FROM tree)`,
            id,
            space,
          )
          const folders = await folderChanges(
            space,
            members.map((m) => m.user_id),
            change,
            a.proof === undefined,
          )
          const review = confirm([old, title, parent, folders], { folders, rows: [] })
          if (review) return review
        } else await change()
      } else
        await run(
          'INSERT INTO team_units(id,space,kind,name,parent) VALUES($1,$2,$3,$4,$5)',
          key,
          space,
          kind,
          title,
          parent,
        )
      await log('组织调整', (old ? '调整' : '新建') + label + ' · ' + (old ? old.name + ' → ' : '') + title)
      return key
    }
    if (op === 'importMembers') {
      const dept = a.department ? await unit(a.department, 'dept') : null,
        group = a.group ? await unit(a.group, 'group') : null
      check(
        Array.isArray(a.entries) && a.entries.length > 0 && a.entries.length <= 200,
        '每批可导入 1 至 200 个账号',
        400,
      )
      const entries = a.entries.map((e) => {
        const account = typeof e?.account === 'string' ? e.account.trim().toLowerCase() : ''
        return {
          account: account.replaceAll('\0', ''),
          role: e?.role,
          invalid: !account || account.length > 150 || /[\x00-\x1f\\/]/.test(account),
        }
      })
      const users = await all(
        `SELECT u.id,u.account,m.role,EXISTS(SELECT 1 FROM invites WHERE direct_to=u.id AND space=$1 AND status='pending' AND expires>$3) pending
      FROM users u LEFT JOIN members m ON m.user_id=u.id AND m.space=$1 WHERE u.account=ANY($2)`,
        space,
        entries.map((e) => e.account),
        Date.now(),
      )
      const index = new Map(users.map((u) => [u.account, u])),
        seen = new Set()
      const rows = entries.map((e) => {
        const u = index.get(e.account)
        const issue = e.invalid
          ? '账号无效'
          : !['viewer', 'editor'].includes(e.role)
            ? '角色无效'
            : seen.has(e.account)
              ? '重复账号'
              : !u
                ? '账号未注册'
                : u.role
                  ? '已在团队'
                  : u.pending
                    ? '待确认邀请'
                    : ''
        if (!issue) seen.add(e.account)
        return { ...e, issue }
      })
      const valid = rows.filter((r) => !r.issue)
      const preview = confirm([dept, group, rows, valid.map((r) => index.get(r.account).id)], { rows })
      if (preview) return preview
      check(valid.length, '没有可邀请的账号', 400)
      const now = Date.now()
      const records = valid.map((r) => ({ key: token(), id: index.get(r.account).id, role: r.role }))
      await run(
        `INSERT INTO invites(token,space,role,expires,issuer,changed,direct_to,department,group_id)
      SELECT key,$1,role,$2,$3,$4,id,$5,$6 FROM jsonb_to_recordset($7::jsonb) AS i(key text,id text,role text)`,
        space,
        now + 86400000,
        user,
        now,
        dept?.id,
        group?.id,
        JSON.stringify(records),
      )
      await log('批量邀请', valid.map((r) => r.account + ' · ' + roleNames[r.role]).join('、'))
      return valid.length
    }
    check(
      op === 'batch' &&
        Array.isArray(a.ids) &&
        a.ids.length > 0 &&
        a.ids.length <= 200 &&
        new Set(a.ids).size === a.ids.length,
      '请选择 1 至 200 名成员',
      400,
    )
    const { action, value } = a
    check(['role', 'dept', 'add', 'drop'].includes(action))
    const role = action === 'role'
    if (role) check(['editor', 'viewer'].includes(value))
    const dest =
      role || (action === 'dept' && !value) ? null : await unit(value, action === 'dept' ? 'dept' : 'group')
    const rows = await all(
      `SELECT m.user_id id,u.name,u.account,m.role,m.department,m.joined,d.name dept,
    EXISTS(SELECT 1 FROM group_members WHERE user_id=m.user_id AND unit=$3) grouped
    FROM members m JOIN users u ON u.id=m.user_id LEFT JOIN team_units d ON d.id=m.department
    WHERE m.space=$1 AND m.user_id=ANY($2) ORDER BY m.user_id`,
      space,
      a.ids,
      dest?.id,
    )
    check(rows.length === a.ids.length, '成员已变化，请刷新', 409)
    if (role)
      check(
        rows.every((r) => ['viewer', 'editor'].includes(r.role)),
        '批量调权仅适用于编辑者与只读者',
      )
    const changed = rows.filter((r) =>
      role
        ? r.role !== value
        : action === 'dept'
          ? r.department !== (dest?.id || null)
          : r.grouped === (action === 'drop'),
    )
    const ids = changed.map((r) => r.id)
    const links =
      role && value === 'viewer'
        ? await all(
            `SELECT share_id FROM cloud_docs WHERE space=$1 AND share_by=ANY($2) AND live ORDER BY id`,
            space,
            ids,
          )
        : []
    const result = role
      ? roleNames[value]
      : action === 'dept'
        ? dest?.name || '未分配'
        : (action === 'add' ? '加入 ' : '移出 ') + dest.name
    const folders = await folderChanges(
      space,
      ids,
      async () => {
        if (role) {
          await run('UPDATE members SET role=$3 WHERE space=$1 AND user_id=ANY($2)', space, ids, value)
          if (value === 'viewer')
            await run(
              'UPDATE docs SET share=NULL WHERE space=$1 AND share_by=ANY($2) AND share IS NOT NULL',
              space,
              ids,
            )
        } else if (action === 'dept')
          await run(
            'UPDATE members SET department=$3 WHERE space=$1 AND user_id=ANY($2)',
            space,
            ids,
            dest?.id,
          )
        else if (action === 'add')
          await run(
            'INSERT INTO group_members(space,unit,user_id) SELECT $1,$2,unnest($3::text[])',
            space,
            dest.id,
            ids,
          )
        else
          await run(
            'DELETE FROM group_members WHERE space=$1 AND unit=$2 AND user_id=ANY($3)',
            space,
            dest.id,
            ids,
          )
      },
      a.proof === undefined,
    )
    const preview = confirm([action, value, dest, rows, links, folders], {
      folders,
      rows: changed.map((r) => ({
        name: r.name,
        account: r.account || r.id.slice(0, 8),
        before: role ? roleNames[r.role] : action === 'dept' ? r.dept || '未分配' : '',
        after: result,
      })),
      links: links.length,
    })
    if (preview) return preview
    check(ids.length, '没有需要调整的成员', 400)
    await log(
      role ? '批量调权' : '组织调整',
      result +
        ' · ' +
        changed
          .map((r) => (r.account || r.name) + (role ? '（原' + roleNames[r.role] + '）' : ''))
          .join('、') +
        (links.length ? ' · 撤销 ' + links.length + ' 条外链' : '') +
        (folders.length ? ' · 文件和文件夹权限变化 ' + folders.length + ' 项' : ''),
    )
    return ids.length
  }
  return { act, inbox }
}
