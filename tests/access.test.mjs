import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'
import { connection } from '../server/config.mjs'
import pg from 'pg'

test('文件夹继承、目录移动、回收站、权限检查和外链生命周期', async (t) => {
  const { db, schema } = await temporaryStore(t)
  const reg = async (account) =>
    db.userFor(
      await db.authenticate('', { op: 'register', account, name: account, password: 'test-password' }),
    )
  const o = await reg('owner'),
    a = await reg('admin'),
    e = await reg('editor'),
    v = await reg('reader'),
    x = await reg('guest')
  const space = await db.action(o, { op: 'team', name: '权限测试' })
  const op = (user, op, p = {}, bytes) => db.action(user, { op, space, ...p }, bytes)
  for (const [id, role] of [
    [a, 'editor'],
    [e, 'editor'],
    [v, 'viewer'],
  ])
    await op(id, 'join', { token: await op(o, 'invite', { role }) })
  await op(o, 'member', { id: a, role: 'admin' })
  const folder = (name, parent) => op(o, 'create', { template: 'folder', name, parent })
  const root = await folder('根'),
    f = await folder('受限', root),
    sub = await folder('下级', f)
  const id = await op(e, 'upload', { name: '机密.txt', parent: sub }, Buffer.from('测试关键词'))
  const other = await op(e, 'upload', { name: '其他.txt' }, Buffer.from('other'))
  const share = (u, id) => op(u, 'share', { id, enabled: true, days: 1 })
  const acl = async (folder, entries, limited = true) => {
    const info = await op(o, 'folderInfo', { id: folder })
    return op(o, 'setFolder', {
      id: folder,
      limited,
      version: info.version,
      entries,
      revoke: info.links.map((l) => l.id),
    })
  }
  const policy = async (expected, policy) => {
    const affected = await op(o, 'policyPreview', { policy })
    await op(o, 'setPolicy', { policy, expected, revoke: affected.map((r) => r.id) })
    return affected
  }
  await assert.rejects(share(o, id))
  await assert.rejects(op(a, 'setPolicy', { policy: 'editors', expected: 'internal', revoke: [] }))
  await policy('internal', 'editors')
  const token = await share(e, id),
    extra = await share(a, other)
  for (const user of [v, x]) await op(user, 'receive', { token })
  await op(v, 'star', { id, star: true })
  await assert.rejects(op(e, 'folderInfo', { id: f }))
  await assert.rejects(op(e, 'inspectMember', { id: v }))
  await assert.rejects(op(o, 'setFolder', { id: f, limited: true, version: 1, entries: [] }))
  await acl(f, [{ id: e, level: 'viewer' }])
  await assert.rejects(share(o, id))
  await assert.rejects(op(x, 'receive', { token }))
  for (const user of [v, x]) {
    await assert.rejects(db.file(user, id))
    assert.ok(!(await db.state(user, '关键词')).docs.some((d) => [id, f, sub].includes(d.id)))
  }
  const docs = (await db.state(e, '关键词')).docs
  assert.equal(docs.find((d) => d.id === id).role, 'viewer')
  await assert.rejects(op(e, 'save', { id, version: 1 }, Buffer.from('绕过')))
  await assert.rejects(op(e, 'create', { name: '写入', parent: sub, template: 'blank.md' }))
  await assert.rejects(op(e, 'delete', { id: root }))
  await assert.rejects(op(e, 'move', { id: other, parent: sub }))
  await assert.rejects(acl(sub, [{ id: e, level: 'editor' }]))
  await assert.rejects(acl(f, [{ id: v, level: 'editor' }]))
  const review = await op(a, 'inspectDoc', { id })
  assert.equal(review.people.find((r) => r.id === e).role, 'viewer')
  assert.equal(review.people.find((r) => r.id === v).role, null)
  assert.equal((await op(e, 'inspectDoc', { id })).people.length, 1)
  assert.ok(!(await op(a, 'inspectMember', { id: v })).some((d) => d.id === id))
  await op(o, 'delete', { id })
  assert.ok(!(await db.state(e)).docs.some((d) => d.id === id))
  await assert.rejects(op(e, 'restore', { id }))
  await op(a, 'restore', { id })
  await acl(f, [
    { id: e, level: 'editor' },
    { id: v, level: 'viewer' },
  ])
  await db.file(v, id)
  await assert.rejects(op(e, 'movePreview', { id }))
  const preview = await op(a, 'movePreview', { id: other, parent: f })
  assert.equal(preview[0].links.length, 1)
  await assert.rejects(op(a, 'move', { id: other, parent: f }))
  await op(a, 'move', { id: other, parent: f, preview })
  await assert.rejects(op(x, 'receive', { token: extra }))
  await acl(sub, [])
  await assert.rejects(db.file(v, id))
  const nested = await op(o, 'inspectDoc', { id })
  assert.equal(nested.people.find((p) => p.id === v).reason, '下级')
  await acl(f, [], false)
  await assert.rejects(db.file(e, id))
  await acl(sub, [], false)
  await db.file(e, id)
  await assert.rejects(db.file(x, id))
  const byEditor = await share(e, id)
  await op(x, 'receive', { token: byEditor })
  const byAdmin = await share(a, other)
  await assert.rejects(op(o, 'setPolicy', { policy: 'managers', expected: 'editors', revoke: [] }))
  assert.equal((await policy('editors', 'managers')).length, 1)
  await assert.rejects(db.file(x, id))
  await assert.rejects(share(e, id))
  await op(x, 'receive', { token: byAdmin })
  assert.ok((await op(o, 'inspectDoc', { id: other })).people.some((p) => p.id === x && p.received))
  const client = new pg.Client({ ...connection, options: '-c search_path=' + schema })
  await client.connect()
  try {
    await client.query('UPDATE docs SET share_expires=0 WHERE id=$1', [other])
  } finally {
    await client.end()
  }
  await assert.rejects(db.file(x, other))
  await assert.rejects(op(x, 'receive', { token: byAdmin }))
  const before = await op(o, 'shareList')
  await share(o, other)
  await assert.rejects(op(o, 'share', { id: other, enabled: false, handle: before[0].handle }))
  await assert.rejects(op(o, 'revokeShares', { handles: before.map((r) => r.handle) }))
  await share(o, id)
  const shares = await op(a, 'shareList')
  await op(a, 'revokeShares', { handles: shares.map((s) => s.handle) })
  assert.equal((await op(o, 'shareList')).length, 0)
  const issued = await share(a, id)
  await op(x, 'receive', { token: issued })
  await op(o, 'member', { id: a, role: 'editor' })
  await assert.rejects(db.file(x, id))
  await op(o, 'member', { id: a, role: 'admin' })
  await assert.rejects(op(x, 'receive', { token: issued }))
  await acl(f, [{ id: e, level: 'editor' }])
  await op(o, 'member', { id: e, role: 'remove' })
  await op(e, 'join', { token: await op(o, 'invite', { role: 'editor' }) })
  await assert.rejects(db.file(e, id))
})
