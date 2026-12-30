import pg from 'pg'
import { connection } from '../server/config.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'

test('临时授权、批量审批、到期恢复、撤销与审计', async (t) => {
  const { db, schema } = await temporaryStore(t)
  async function register(account) {
    return db.userFor(
      await db.authenticate('', { op: 'register', account, name: account, password: 'temporary-test' }),
    )
  }
  const owner = await register('负责人'),
    e = await register('编辑员'),
    v = await register('阅读者'),
    admin = await register('管理员')
  const space = await db.action(owner, { op: 'team', name: '项目组' })
  const op = (op, args = {}, user = owner) => db.action(user, { op, space, ...args })
  for (const [user, role] of [
    [e, 'editor'],
    [v, 'viewer'],
    [admin, 'editor'],
  ])
    await op('join', { token: await op('invite', { role }) }, user)
  await op('member', { id: admin, role: 'admin' })
  const parent = await op('create', { name: '方案', template: 'folder' })
  const id = await op('create', { name: '敏感信息.md', template: 'blank.md', parent })
  const sibling = await op('create', { name: '资料.md', template: 'blank.md', parent })
  const role = async (user, key = id) => (await db.state(user)).docs.find((d) => d.id === key)?.role
  const set = async (key, entries = [], units = [], info, limited = true) => {
    const { scope, version, links } =
      info || (await op(key === parent ? 'folderInfo' : 'fileInfo', { id: key }))
    return op(key === parent ? 'setFolder' : 'setFile', {
      id: key,
      scope,
      version,
      limited,
      entries,
      units,
      revoke: links.map((l) => l.id),
    })
  }

  const client = new pg.Client({ ...connection, options: '-c search_path=' + schema })
  await client.connect()
  t.after(() => client.end())
  const audit = async (tab = 'events', extra = {}) =>
    (await op('permissionAudit', { tab, ...extra }, admin)).rows
  const ask = async (key, user, level, hours) =>
    (await op('requestAccess', { id: key, target: key, level, hours }, user)).id
  const batch = (ids, approve = true, args = {}, user = admin) =>
    op('batchReview', { ids, approve, ...args }, user)
  await set(id, [
    { id: e, level: 'viewer' },
    { id: v, level: 'deny' },
  ])
  await set(sibling)
  const first = await ask(id, e, 'editor', 24),
    second = await ask(id, v, 'viewer', 1),
    third = await ask(sibling, e, 'viewer', 0)
  await assert.rejects(batch([first, second], true, { hours: 24 }))
  await assert.rejects(batch([first, first]))
  await assert.rejects(batch([first, second], true, {}, e))
  await assert.rejects(batch([first, second], true, { space: await op('team', { name: '其他' }) }, owner))
  await op('cancelRequest', { id: third }, e)
  await assert.rejects(batch([first, third]))
  assert.equal(await role(e), 'viewer')
  assert.equal((await audit('active')).length, 0)
  assert.equal(await batch([first, second], true, { note: '临时核对' }), 2)
  assert.equal(await role(e), 'editor')
  assert.equal(await role(v), 'viewer')
  await assert.rejects(op('permissionAudit', {}, e))
  const live = await audit('soon')
  assert.equal(live.length, 2)
  assert.equal((await audit('active', { q: '阅读者' })).length, 1)
  assert.equal((await audit('events', { q: '临时核对', group: 'review', days: 1 })).length, 2)
  assert.equal((await audit('events', { q: '批量批准' })).length, 1)
  const inspection = await op('inspectDoc', { id }, e)
  assert.match(inspection.people[0].sources[0], /临时个人授权/)
  const old = await op('fileInfo', { id })
  const approved = (await op('accessRequests', { tab: 'mine' }, e)).rows.find((r) => r.id === first)
  await op('readRequests', { ids: [first] }, e)
  const revoke = live.find((r) => r.request_id === second).id
  await assert.rejects(op('revokeTemporary', { id: revoke }, e))
  await op('revokeTemporary', { id: revoke })
  assert.equal(await role(v), undefined)
  await assert.rejects(op('revokeTemporary', { id: revoke }))
  await client.query('UPDATE temporary_permissions SET expires=$1 WHERE request_id=$2', [
    Date.now() - 1,
    first,
  ])
  assert.equal(await role(e), 'viewer')
  await assert.rejects(db.action(e, { op: 'save', id, version: old.version }, Buffer.from('changed')))
  await assert.rejects(set(id, [], [], old))
  assert.equal((await audit('ended')).length, 2)
  for (let i = 0; i < 90 && !(await audit('events', { q: '权限到期' })).length; i++)
    await new Promise((r) => setTimeout(r, 100))
  const history = (await op('accessRequests', { tab: 'mine' }, e)).rows.find((r) => r.id === first)
  assert.equal(history.changed, approved.changed)
  assert.equal(history.seen, false)
  assert.equal(history.ended, history.expires)
  const expired = await audit('events', { q: '权限到期' })
  assert.equal(expired.length, 1)
  assert.equal(expired[0].actor, '系统')
  assert.equal((await op('teamInfo', { tab: 'logs', filter: '权限到期' })).rows[0].name, '系统')
  await assert.rejects(set(id, [{ id: e, level: 'editor', hours: -1 }]))
  await assert.rejects(set(id, [{ id: e, level: 'deny', hours: 1 }]))
  const dept = await op('unitSave', { kind: 'dept', name: '产品部' })
  const sub = await op('unitSave', { kind: 'dept', parent: dept, name: '交互组' })
  const assign = { action: 'dept', value: sub, ids: [e] }
  await op('batch', { ...assign, proof: (await op('batch', assign)).proof })
  await set(parent, [], [{ id: dept, level: 'viewer', descendants: true }])
  await set(parent, [], [{ id: dept, level: 'editor', descendants: true, hours: 720 }])
  assert.equal(await role(e, parent), 'editor')
  const deptGrant = (await audit('active', { q: '产品部' }))[0]
  await op('revokeTemporary', { id: deptGrant.id })
  assert.equal(await role(e, parent), 'viewer')
  const group = await op('unitSave', { kind: 'group', name: '小组' })
  const add = { action: 'add', ids: [e, v], value: group }
  await op('batch', { ...add, proof: (await op('batch', add)).proof })
  await set(parent, [], [{ id: group, level: 'editor', hours: 168 }])
  assert.equal(await role(e, parent), 'editor')
  assert.equal(await role(v, parent), 'viewer')
  assert.equal(await role(v), undefined)
  assert.equal((await audit('soon')).length, 0)
  const org = (await op('organization')).find((u) => u.id === group)
  assert.ok(org.folders[0].expires > Date.now())
  await assert.rejects(op('unitDelete', { id: group, kind: 'group' }))
  const info = await op('folderInfo', { id: parent })
  const keep = info.units.find((u) => u.id === group).temporary.id
  await set(parent, [], [{ id: group, level: 'editor', keep }])
  assert.equal((await audit('active'))[0].id, keep)
  await set(sibling, [{ id: e, level: 'editor', hours: 1 }])
  assert.equal(await role(e, sibling), 'editor')
  await op('revokeTemporary', { id: keep })
  assert.equal(await role(e, sibling), undefined)
  await set(parent, [], [], undefined, false)
  await set(sibling)
  assert.equal(await role(e, sibling), undefined)
  const a = await ask(sibling, e, 'editor', 1),
    b = await ask(sibling, v, 'viewer', 24)
  assert.equal(await batch([a, b], false), 2)
  assert.equal(await role(e, sibling), undefined)
  const final = await ask(sibling, e, 'editor', 0)
  await op('reviewRequest', { id: final, approve: true, hours: 1 })
  assert.equal(await role(e, sibling), 'editor')
  await op('leave', {}, e)
  await op('join', { token: await op('invite', { role: 'editor' }) }, e)
  assert.equal(await role(e, sibling), undefined)
  assert.equal(
    (await op('accessRequests', { tab: 'mine' }, e)).rows.find((r) => r.id === first).ending,
    '权限到期',
  )
})
