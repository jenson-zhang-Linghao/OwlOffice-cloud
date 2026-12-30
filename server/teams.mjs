import { randomUUID } from 'node:crypto'
export const teamSchema = `
  ALTER TABLE spaces ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
  ALTER TABLE spaces ADD COLUMN IF NOT EXISTS sample boolean NOT NULL DEFAULT false;
  ALTER TABLE members ADD COLUMN IF NOT EXISTS joined bigint;
  ALTER TABLE members ALTER COLUMN joined SET DEFAULT (extract(epoch from now())*1000)::bigint;
  DO $$ BEGIN
    IF EXISTS (SELECT s.id FROM spaces s LEFT JOIN members m ON m.space=s.id
      GROUP BY s.id HAVING count(*) FILTER(WHERE m.role='owner')<>1)
    THEN RAISE EXCEPTION '空间所有者数量异常，请检查 members'; END IF;
  END $$;
  CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON members(space) WHERE role='owner';
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS handle text DEFAULT gen_random_uuid()::text;
  CREATE UNIQUE INDEX IF NOT EXISTS invite_handle ON invites(handle);
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS issuer text REFERENCES users;
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS recipient text REFERENCES users;
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS changed bigint;
  ALTER TABLE invites ADD COLUMN IF NOT EXISTS registered text REFERENCES users;
  CREATE TABLE IF NOT EXISTS transfers(space text PRIMARY KEY REFERENCES spaces, id text UNIQUE NOT NULL,
    sender text NOT NULL REFERENCES users, target text NOT NULL REFERENCES users, created bigint NOT NULL);
  CREATE TABLE IF NOT EXISTS team_events(seq bigserial PRIMARY KEY, space text REFERENCES spaces,
    actor text REFERENCES users, kind text, detail text, created bigint);
  CREATE INDEX IF NOT EXISTS team_event_stream ON team_events(space,seq DESC);
  CREATE INDEX IF NOT EXISTS team_invitations ON invites(space,expires DESC);
`

export const roleNames = { owner: '所有者', admin: '管理员', editor: '编辑者', viewer: '只读者' }
const basic = ['editor', 'viewer']
const managers = ['owner', 'admin']
export const teamActions = new Set([
  'teamInfo',
  'invite',
  'revoke',
  'renew',
  'member',
  'leave',
  'renameTeam',
  'join',
  'previewInvite',
  'transfer',
  'respondTransfer',
  'access',
])
export function teamService({ check, get, all, run, token, name, membership, verifyPassword }) {
  async function event(space, user, kind, detail) {
    await run(
      'INSERT INTO team_events(space,actor,kind,detail,created) VALUES ($1,$2,$3,$4,$5)',
      space,
      user,
      kind,
      detail,
      Date.now(),
    )
  }
  async function invitation(key) {
    const row = await get(
      `SELECT i.space,i.role,i.expires::float8,s.name,u.name issuer,i.registered
      FROM invites i JOIN spaces s ON s.id=i.space LEFT JOIN users u ON u.id=i.issuer
      WHERE s.archived IS NULL AND i.direct_to IS NULL AND i.token=$1 AND status='pending' AND i.expires>$2 AND s.personal=0`,
      key,
      Date.now(),
    )
    check(row && basic.includes(row.role), '邀请已过期、撤销或使用', 404)
    return row
  }
  async function account(user) {
    check((await get('SELECT account FROM users WHERE id=$1', user))?.account, '请先绑定正式账号', 403)
  }
  async function team(user, a) {
    const { op, id, role } = a
    if (op === 'join' || op === 'previewInvite') {
      const { registered, ...invite } = await invitation(a.token)
      if (op === 'previewInvite') return invite
      await account(user)
      check(!registered || user === registered, '请使用受邀注册的账号加入', 403)
      check(!(await membership(user, invite.space)), '你已加入该团队', 409)
      await run('INSERT INTO members(space,user_id,role) VALUES ($1,$2,$3)', invite.space, user, invite.role)
      await run(
        "UPDATE invites SET status='used',recipient=$1,changed=$2 WHERE token=$3",
        user,
        Date.now(),
        a.token,
      )
      await run(
        "UPDATE invites SET status='revoked',changed=$3 WHERE space=$1 AND direct_to=$2 AND status='pending'",
        invite.space,
        user,
        Date.now(),
      )
      await event(invite.space, user, '加入团队', roleNames[invite.role])
      return invite.space
    }
    const space = a.space
    const self = await membership(user, space)
    check(self && !self.personal)
    check(!self.archived || ['teamInfo', 'access'].includes(op), '团队已归档，仅可查看', 409)
    const owner = self.role === 'owner',
      manage = managers.includes(self.role)
    const log = (kind, detail) => event(space, user, kind, detail)
    if (op === 'teamInfo') {
      const info = await get('SELECT name,icon,description,sample FROM spaces WHERE id=$1', space)
      const transfer = await get(
        `SELECT t.id,t.sender,t.target,u.name,t.created::float8 FROM transfers t JOIN users u ON u.id=t.target WHERE space=$1 AND ($2=sender OR $2=target)`,
        space,
        user,
      )
      const page = Math.max(0, Math.min(100000, Number(a.page) | 0)),
        size = 20
      const q = String(a.q || '').slice(0, 150)
      const filter = String(a.filter || '')
      let rows = []
      if (a.tab === 'logs') {
        check(manage)
        rows = await all(
          `SELECT coalesce(u.name,'系统') name,e.kind,e.detail,e.created::float8,e.seq id FROM team_events e LEFT JOIN users u ON u.id=e.actor
          WHERE e.space=$1 AND strpos(lower(coalesce(u.name,'系统')||' '||detail||' '||kind),lower($2))>0 AND ($3='' OR kind=$3)
          AND created >= $4 ORDER BY e.seq DESC LIMIT 21 OFFSET $5`,
          space,
          q,
          filter,
          Number(a.since) || 0,
          page * size,
        )
      } else if (a.tab === 'invites') {
        check(manage)
        rows = await all(
          `SELECT i.handle id,i.role,i.expires::float8,i.changed::float8,u.name issuer,v.name recipient,w.account direct,
          CASE WHEN status='pending' AND expires<=$2 THEN 'expired' ELSE status END status
          FROM invites i LEFT JOIN users u ON u.id=i.issuer LEFT JOIN users v ON v.id=i.recipient LEFT JOIN users w ON w.id=i.direct_to WHERE i.space=$1 AND (NOT $4 OR (i.status='pending' AND i.expires>$2))
          ORDER BY i.expires DESC,i.handle LIMIT 21 OFFSET $3`,
          space,
          Date.now(),
          page * size,
          filter === 'pending',
        )
      } else if (!a.tab || a.tab === 'members') {
        const selectAll = a.selectAll === true
        if (selectAll) check(manage)
        rows = await all(
          `SELECT u.id,u.name,m.role,m.joined::float8,u.account IS NOT NULL bound,
          CASE WHEN $5 THEN u.account END account,d.name department,
          ARRAY(SELECT g.name FROM group_members gm JOIN team_units g ON g.id=gm.unit WHERE gm.space=m.space AND gm.user_id=m.user_id ORDER BY g.name) groups
          FROM members m JOIN users u ON u.id=m.user_id LEFT JOIN team_units d ON d.id=m.department WHERE m.space=$1 AND ($2='' OR role=$2)
          AND strpos(lower(u.name||CASE WHEN $5 THEN ' '||coalesce(u.account,'') ELSE '' END),lower($3))>0
          AND ($6='' OR ($6='none' AND m.department IS NULL) OR m.department=$6
            OR EXISTS(SELECT 1 FROM group_members gm WHERE gm.space=m.space AND gm.user_id=m.user_id AND gm.unit=$6))
          AND (NOT $7 OR m.role IN ('editor','viewer'))
          ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.name,u.id LIMIT $8 OFFSET $4`,
          space,
          filter,
          q,
          selectAll ? 0 : page * size,
          manage,
          manage ? a.unit || '' : '',
          selectAll && a.basicOnly === true,
          selectAll ? 201 : 21,
        )
        if (selectAll) {
          check(rows.length <= 200, '匹配超过 200 人，请按部门、成员组或关键词缩小范围', 400)
          return rows.map((r) => r.id)
        }
      }
      return {
        ...info,
        role: self.role,
        manage,
        transfer,
        more: rows.length > size,
        rows: rows.slice(0, size),
      }
    }
    if (op === 'access') {
      check(manage || id === user)
      check(await membership(id, space))
      return all(
        `SELECT d.id,d.name FROM marks m JOIN cloud_docs d ON d.id=m.doc WHERE d.space=$1 AND m.user_id=$2 AND m.link=d.share AND d.live ORDER BY d.name`,
        space,
        id,
      )
    }
    await account(user)
    if (op === 'renameTeam') {
      check(manage)
      const title = name(a.name)
      check(
        a.description === undefined || (typeof a.description === 'string' && a.description.length <= 240),
        '简介不能超过 240 字',
        400,
      )
      check(a.icon === undefined || [1, 2, 3].includes(a.icon))
      await run(
        'UPDATE spaces SET name=$2,icon=coalesce($3,icon),description=coalesce($4,description) WHERE id=$1',
        space,
        title,
        a.icon,
        a.description,
      )
      return log('修改团队', title)
    }
    if (['invite', 'revoke', 'renew'].includes(op)) {
      check(manage)
      let invitedRole = role
      if (op !== 'invite') {
        const old = await get(
          `UPDATE invites SET status='revoked',changed=$3 WHERE space=$1 AND handle=$2 AND status='pending' RETURNING role,direct_to`,
          space,
          id,
          Date.now(),
        )
        check(old, '邀请已变更，请刷新', 409)
        check(!old.direct_to || op === 'revoke', '请通过批量导入重新邀请', 400)
        invitedRole = old.role
        await log('撤销邀请', roleNames[invitedRole] + ' · ' + id.slice(0, 8))
        if (op === 'revoke') return
      }
      check(basic.includes(invitedRole))
      const link = token(),
        handle = randomUUID()
      await run(
        'INSERT INTO invites(token,space,role,expires,issuer,changed,handle) VALUES($1,$2,$3,$4,$5,$6,$7)',
        link,
        space,
        invitedRole,
        Date.now() + 86400000,
        user,
        Date.now(),
        handle,
      )
      await log('生成邀请', roleNames[invitedRole] + ' · ' + handle.slice(0, 8))
      return link
    }
    const pending = await get('SELECT * FROM transfers WHERE space=$1', space)
    if (op === 'respondTransfer') {
      check(pending && pending.id === id, '交接申请已失效', 409)
      const cancel = a.decision === 'cancel'
      check(
        cancel
          ? owner && pending.sender === user
          : pending.target === user && ['accept', 'reject'].includes(a.decision),
      )
      check(
        (await membership(pending.sender, space))?.role === 'owner' &&
          (await membership(pending.target, space)),
      )
      if (a.decision === 'accept') {
        await run("UPDATE members SET role='admin' WHERE space=$1 AND user_id=$2", space, pending.sender)
        await run("UPDATE members SET role='owner' WHERE space=$1 AND user_id=$2", space, user)
      }
      await run('DELETE FROM transfers WHERE space=$1', space)
      return log(
        cancel ? '撤回转让' : a.decision === 'accept' ? '接受转让' : '拒绝转让',
        pending.sender.slice(0, 8) + ' → ' + pending.target.slice(0, 8),
      )
    }
    const target = op === 'leave' ? user : id
    const person = check(
      await get(
        'SELECT m.role,u.name,u.account FROM members m JOIN users u ON u.id=m.user_id WHERE m.space=$1 AND m.user_id=$2',
        space,
        target,
      ),
      '成员已变更',
      409,
    )
    const label = person.name + ' · ' + target.slice(0, 8)
    if (op === 'transfer') {
      check(owner && target !== user && person.account)
      check(!pending, '已有待确认的交接申请', 409)
      await verifyPassword(user, a.password)
      await run(
        'INSERT INTO transfers(space,id,sender,target,created) VALUES ($1,$2,$3,$4,$5)',
        space,
        randomUUID(),
        user,
        target,
        Date.now(),
      )
      return log('发起转让', label)
    }
    check(person.role !== 'owner', '所有者须先完成团队转让')
    const leave = op === 'leave',
      remove = leave || role === 'remove'
    if (!leave) {
      check(manage && id !== user)
      check(owner || (basic.includes(person.role) && role !== 'admin'))
      check(remove || basic.includes(role) || (role === 'admin' && person.account))
      check(!a.expected || a.expected === person.role, '成员权限已更新，请刷新', 409)
    }
    if (remove) {
      if (a.revokeLinks && !leave) {
        const links = await all(
          `UPDATE docs d SET share=NULL FROM marks m WHERE d.space=$1 AND m.user_id=$2 AND m.doc=d.id AND m.link=d.share RETURNING d.id`,
          space,
          target,
        )
        await log('撤销分享', label + ' · ' + links.length + ' 份文件')
      }
      await run(
        'UPDATE marks SET link=NULL WHERE user_id=$1 AND doc IN (SELECT id FROM docs WHERE space=$2)',
        target,
        space,
      )
      await run(
        'DELETE FROM folder_rules WHERE user_id=$1 AND folder IN (SELECT id FROM docs WHERE space=$2)',
        target,
        space,
      )
      await run('DELETE FROM members WHERE space=$1 AND user_id=$2', space, target)
      if (pending?.target === target) await run('DELETE FROM transfers WHERE space=$1', space)
    } else {
      await run('UPDATE members SET role=$1 WHERE space=$2 AND user_id=$3', role, space, target)
    }
    const revoked = await all(
      `UPDATE docs d SET share=NULL FROM spaces s WHERE s.id=d.space AND d.space=$1 AND d.share_by=$2 AND d.share IS NOT NULL AND NOT cloud_publish(s.policy,$3) RETURNING d.name`,
      space,
      target,
      remove ? null : role,
    )
    if (revoked.length) await log('撤销分享', label + ' · 角色变化，撤销 ' + revoked.length + ' 条外链')
    if (person.role === 'admin' && (remove || role !== 'admin'))
      await run(
        "UPDATE invites SET status='revoked',changed=$1 WHERE space=$2 AND issuer=$3 AND status='pending'",
        Date.now(),
        space,
        target,
      )
    return log(
      leave ? '退出团队' : remove ? '移除成员' : '调整权限',
      label + ' · ' + roleNames[person.role] + (remove ? '' : ' → ' + roleNames[role]),
    )
  }
  return { team, event, account, invitation }
}
