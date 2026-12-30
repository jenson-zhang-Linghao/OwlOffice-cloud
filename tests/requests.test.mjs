import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'

test('单文件授权、审批、通知、上级限制和旧申请失效', async (t) => {
  const { db } = await temporaryStore(t)
  async function register(account) {
    return db.userFor(
      await db.authenticate('', { op: 'register', account, name: account, password: 'temporary-test' }),
    )
  }
  const owner = await register('负责人'),
    e = await register('编辑员'),
    v = await register('阅读者'),
    guest = await register('外部用户'),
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
  await op('setPolicy', { expected: 'internal', policy: 'editors', revoke: [] })
  const token = await op('share', { id, enabled: true })
  await op('receive', { token }, guest)
  await assert.rejects(op('fileInfo', { id }, e))
  await assert.rejects(op('folderInfo', { id }))
  await assert.rejects(op('fileInfo', { id: parent }))
  const group = await op('unitSave', { kind: 'group', name: '项目成员' })
  const batch = { action: 'add', value: group, ids: [e, v] }
  await op('batch', { ...batch, proof: (await op('batch', batch)).proof })
  await set(id, [{ id: e, level: 'deny' }], [{ id: group, level: 'editor' }])
  assert.equal(await role(e), undefined)
  assert.equal(await role(e, sibling), 'editor')
  assert.equal(await role(v), 'viewer')
  await assert.rejects(db.file(guest, id))
  await assert.rejects(op('share', { id, enabled: true }))
  await assert.rejects(op('requestInfo', { id }, guest))
  const info = await op('requestInfo', { id }, e)
  assert.ok(!JSON.stringify(info).includes('敏感信息'))
  assert.equal(info.choices.length, 2)
  const ask = (user = e, level = 'viewer', target = id) =>
    op('requestAccess', { id, level, target, reason: '评审' }, user)
  const review = (id, approve, user = admin) => op('reviewRequest', { id, approve, note: '答复' }, user)
  const list = async (user, tab = 'mine') => (await op('accessRequests', { tab }, user)).rows
  await assert.rejects(ask(v, 'editor'))
  await assert.rejects(ask(e, 'viewer', parent))
  const first = await ask()
  await assert.rejects(ask())
  await assert.rejects(review(first.id, true, e))
  await assert.rejects(list(e, 'pending'))
  await assert.rejects(op('cancelRequest', first, v))
  assert.equal((await list(v)).length, 0)
  assert.equal((await list(e))[0].title, null)
  assert.equal((await list(admin, 'pending'))[0].title, '方案 / 敏感信息.md')
  assert.equal((await op('requestNotices'))[0].pending, 1)
  await op('cancelRequest', first, e)
  await assert.rejects(review(first.id, true))
  const second = await ask()
  await review(second.id, false)
  assert.equal((await list(e))[0].note, '答复')
  assert.equal(await role(e), undefined)
  assert.equal((await op('requestNotices', {}, e))[0].unread, 1)
  await op('readRequests', { ids: [second.id] }, e)
  assert.deepEqual(await op('requestNotices', {}, e), [])
  const stale = await op('fileInfo', { id })
  const third = await ask()
  const decisions = await Promise.allSettled([review(third.id, true), review(third.id, true, owner)])
  assert.equal(decisions.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(await role(e), 'viewer')
  await assert.rejects(set(id, [], [], stale))
  await assert.rejects(db.action(e, { op: 'save', id, version: stale.version }, Buffer.from('x')))
  const fourth = await ask(e, 'editor')
  await review(fourth.id, true)
  await db.action(e, { op: 'save', id, version: stale.version }, Buffer.from('ok'))
  assert.equal(await role(e), 'editor')
  await set(parent)
  assert.equal(await role(e), undefined)
  await assert.rejects(ask(e, 'editor'))
  const fifth = await ask(e, 'viewer', parent)
  await review(fifth.id, true)
  assert.equal(await role(e), 'viewer')
  assert.equal(await role(e, sibling), 'viewer')
  const sixth = await ask(e, 'editor', parent)
  await set(parent, [{ id: e, level: 'editor' }])
  await assert.rejects(review(sixth.id, true))
  assert.equal((await list(e)).find((r) => r.id === sixth.id).status, 'invalid')
  await set(id)
  const moved = await ask()
  const destination = await op('create', { name: '备份', template: 'folder', parent })
  await op('move', { ids: [id], parent: destination })
  await assert.rejects(review(moved.id, true))
  assert.equal(await role(e), undefined)
  const denied = await ask()
  await set(id, [{ id: e, level: 'deny' }])
  await assert.rejects(review(denied.id, true))
  const archived = await ask()
  const preview = await op('archive')
  assert.equal(preview.requests, 1)
  await op('archive', { proof: preview.proof })
  await assert.rejects(ask())
  const expected = (await db.state(owner)).spaces.find((s) => s.id === space).archived
  await op('restoreTeam', { expected })
  await assert.rejects(review(archived.id, true))
  const seventh = await ask()
  await op('delete', { id })
  await op('restore', { id })
  await assert.rejects(review(seventh.id, true))
  const eighth = await ask()
  await op('leave', {}, e)
  await assert.rejects(review(eighth.id, true))
  await set(id, [], [], undefined, false)
  await assert.rejects(op('receive', { token }, guest))
})
