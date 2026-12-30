import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'

test('组织授权动态生效、嵌套限制、个人例外、调动预览及旧链接撤销', async (t) => {
  const { db } = await temporaryStore(t)
  const register = async (account) =>
    db.userFor(
      await db.authenticate('', { op: 'register', account, name: account, password: 'temporary-test' }),
    )
  const owner = await register('负责人'),
    e = await register('编辑员'),
    v = await register('阅读者'),
    guest = await register('外部用户')
  const space = await db.action(owner, { op: 'team', name: '设计团队' })
  const op = (op, args = {}, user = owner) => db.action(user, { op, space, ...args })
  const apply = async (opName, args) => {
    const preview = await op(opName, args)
    assert.ok(preview.proof)
    await op(opName, { ...args, proof: preview.proof })
    return preview
  }
  for (const [user, role] of [
    [e, 'editor'],
    [v, 'viewer'],
  ])
    await op('join', { token: await op('invite', { role }) }, user)
  const root = await op('unitSave', { kind: 'dept', name: '产品' })
  const sub = await op('unitSave', { kind: 'dept', parent: root, name: '客户端' })
  const group = await op('unitSave', { kind: 'group', name: '评审会' })
  const other = await op('team', { name: '销售部' })
  const remote = await op('unitSave', { kind: 'group', name: '其他', space: other })
  const parent = await op('create', { name: '机密', template: 'folder' })
  const child = await op('create', { name: '项目', template: 'folder', parent })
  const id = await op('create', { name: '方案.md', template: 'blank.md', parent: child })
  await op('setPolicy', { expected: 'internal', policy: 'editors', revoke: [] })
  const token = await op('share', { enabled: true, id })
  await op('receive', { token }, guest)
  const info = (id = parent) => op('folderInfo', { id })
  const set = async (units, entries = [], id = parent, limited = true, ctx) => {
    const { scope, version, links } = ctx || (await info(id))
    return op('setFolder', { id, scope, version, limited, units, entries, revoke: links.map((l) => l.id) })
  }
  const dept = { id: root, level: 'viewer' },
    tree = { ...dept, descendants: true },
    team = { id: group, level: 'editor' }
  const role = async (user) => (await db.state(user)).docs.find((d) => d.id === id)?.role
  await assert.rejects(set([{ id: remote, level: 'editor' }]))
  await assert.rejects(set([tree, dept]))
  await assert.rejects(set([{ ...team, descendants: true }]))
  await assert.rejects(op('folderInfo', { id: parent }, e))
  await set([dept, team])
  await assert.rejects(db.file(guest, id))
  await assert.rejects(op('share', { id, enabled: true }))
  const old = await info()
  await apply('batch', { action: 'dept', value: sub, ids: [e, v] })
  await assert.rejects(set([tree], [], parent, true, old), /重新打开/)
  assert.equal(await role(e), undefined)
  await set([tree, team])
  assert.equal(await role(e), 'viewer')
  assert.equal(await role(owner), 'owner')
  await assert.rejects(db.action(e, { op: 'save', id, version: 1 }, Buffer.from('denied')))
  const add = { action: 'add', value: group, ids: [e, v] }
  const preview = await op('batch', add)
  assert.equal(preview.folders.length, 1)
  assert.equal(preview.folders[0].role, 'viewer')
  assert.equal(preview.folders[0].after, 'editor')
  assert.equal(await role(e), 'viewer')
  await op('batch', { ...add, proof: preview.proof })
  assert.equal(await role(e), 'editor')
  assert.equal(await role(v), 'viewer')
  await db.action(e, { op: 'save', id, version: 1 }, Buffer.from('组织授权'))
  const details = await op('inspectDoc', { id }, e)
  assert.equal(details.people.length, 1)
  assert.match(details.people[0].sources[0], /评审会/)
  assert.match(details.people[0].sources[0], /部门「产品」/)
  const member = await op('inspectMember', { id: e })
  assert.ok(member.find((d) => d.id === id).sources[0].includes('评审会'))
  await set([tree, team], [{ id: e, level: 'viewer' }])
  assert.equal(await role(e), 'viewer')
  await set([tree, team], [{ id: e, level: 'deny' }])
  await assert.rejects(db.file(e, id))
  assert.equal(await role(e), undefined)
  assert.equal((await op('inspectDoc', { id })).people.find((p) => p.id === e).reason, '机密')
  await set([tree])
  await set([team], [], child)
  assert.equal(await role(e), 'viewer')
  const drop = { action: 'drop', value: group, ids: [e, v] }
  const stale = await op('batch', drop)
  await set([tree], [], child)
  await assert.rejects(op('batch', { ...drop, proof: stale.proof }), /重新预览/)
  assert.equal((await op('teamInfo', { unit: group })).rows.length, 2)
  await set([team], [], child)
  const move = { id: sub, expected: '客户端', previous: root, kind: 'dept', parent: null, name: '客户端' }
  const moved = await apply('unitSave', move)
  assert.equal(moved.folders.length, 4)
  assert.equal(await role(e), undefined)
  await apply('batch', { action: 'dept', value: root, ids: [e, v] })
  assert.equal(await role(e), 'viewer')
  await apply('batch', drop)
  assert.equal(await role(e), undefined)
  assert.equal(
    (await db.state(e, '组织授权')).docs.some((d) => d.id === id),
    false,
  )
  await assert.rejects(
    op('unitDelete', { id: group, expected: '评审会', previous: null, kind: 'group' }),
    /文件夹授权/,
  )
  await set([], [], child, false)
  assert.equal(await role(e), 'viewer')
  await op('unitDelete', { id: group, expected: '评审会', previous: null, kind: 'group' })
  await set([{ ...dept, level: 'editor' }])
  await op('delete', { id })
  await apply('batch', { action: 'dept', value: '', ids: [e] })
  await assert.rejects(op('restore', { id }, e))
  await op('restore', { id })
  await apply('importMembers', { entries: [{ account: '外部用户', role: 'editor' }], department: root })
  await op('answerOffer', { id: (await db.state(guest)).offers[0].id, accept: true }, guest)
  assert.equal(await role(guest), 'editor')
  await apply('archive', {})
  assert.equal(await role(guest), 'viewer')
  assert.equal(await role(e), undefined)
  await assert.rejects(info())
})
