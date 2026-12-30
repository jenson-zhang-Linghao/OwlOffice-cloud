import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'
import { createStore } from '../server/store.mjs'
import { connection } from '../server/config.mjs'
import pg from 'pg'
const password = 'test-account-password'
test('账号安全、邀请、管理员、团队隔离与所有权转让', async (t) => {
  const { db } = await temporaryStore(t)
  const register = async (account) =>
    db.userFor(await db.authenticate('', { op: 'register', account, name: account, password }))
  const owner = await register('负责人'),
    admin = await register('副手'),
    person = await register('协作者'),
    other = await register('另一人')
  const guest = await db.userFor(await db.authenticate('', { op: 'guest' }))
  const space = await db.action(owner, { op: 'team', name: '云端' })
  const op = (user, op, params = {}) => db.action(user, { op, space, ...params })
  const invite = (role = 'viewer', u = owner) => op(u, 'invite', { role })
  const join = (u, token) => op(u, 'join', { token })
  const change = (u, id, role, extra = {}) => op(u, 'member', { id, role, ...extra })
  const info = (u, tab = 'members') => op(u, 'teamInfo', { tab })
  const userRole = async (u) => (await db.state(u)).spaces.find((s) => s.id === space)?.role
  await assert.rejects(op(guest, 'team', { name: '禁止' }))
  await assert.rejects(info(other))
  await assert.rejects(invite('admin'))
  const key = await invite('editor')
  assert.equal((await op(person, 'previewInvite', { token: key })).role, 'editor')
  await assert.rejects(join(guest, key))
  const results = await Promise.allSettled([join(person, key), join(other, key)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const member = results[0].status === 'fulfilled' ? person : other
  const outsider = member === person ? other : person
  await assert.rejects(info(member, 'logs'))
  await assert.rejects(info(member, 'invites'))
  assert.ok((await info(member)).rows.every((m) => !m.account))
  await join(admin, await invite())
  await change(owner, admin, 'admin')
  assert.equal(await userRole(admin), 'admin')
  await assert.rejects(change(admin, admin, 'editor'))
  await assert.rejects(change(admin, owner, 'remove'))
  await assert.rejects(change(admin, member, 'admin'))
  await assert.rejects(change(owner, owner, 'viewer'))
  const doc = await op(admin, 'create', { name: '测试.md', template: 'blank.md' })
  await op(owner, 'setPolicy', { policy: 'editors', expected: 'internal', revoke: [] })
  const token = await op(admin, 'share', { id: doc, enabled: true })
  await op(member, 'receive', { token })
  await op(outsider, 'receive', { token })
  assert.equal((await op(admin, 'access', { id: member })).length, 1)
  await change(admin, member, 'viewer')
  await assert.rejects(db.action(member, { op: 'save', id: doc, version: 1 }, Buffer.from('denied')))
  await change(admin, member, 'remove')
  await assert.rejects(db.file(member, doc))
  await db.file(outsider, doc)
  const first = await invite('viewer', admin)
  const list = await info(owner, 'invites')
  assert.ok(!JSON.stringify(list).includes(first))
  const handle = list.rows.find((i) => i.status === 'pending').id
  const second = await op(admin, 'renew', { id: handle })
  await assert.rejects(join(member, first))
  await change(owner, admin, 'editor')
  await assert.rejects(join(member, second))
  await assert.rejects(info(admin, 'invites'))
  await assert.rejects(op(admin, 'renameTeam', { name: '无权改名' }))
  await op(owner, 'renameTeam', { name: '云端', description: '团队简介', icon: 2 })
  assert.equal((await info(admin)).description, '团队简介')
  await join(member, await invite())
  await op(member, 'receive', { token })
  await change(owner, member, 'remove', { revokeLinks: true })
  await assert.rejects(db.file(outsider, doc))
  await assert.rejects(op(owner, 'leave'))
  await assert.rejects(op(owner, 'transfer', { id: admin, password: 'wrong' }))
  await op(owner, 'transfer', { id: admin, password })
  const transfer = (await info(admin)).transfer
  await assert.rejects(op(owner, 'respondTransfer', { id: transfer.id, decision: 'accept' }))
  await op(admin, 'respondTransfer', { id: transfer.id, decision: 'accept' })
  assert.equal(await userRole(admin), 'owner')
  assert.equal(await userRole(owner), 'admin')
  await assert.rejects(op(admin, 'respondTransfer', { id: transfer.id, decision: 'accept' }))
  assert.ok((await info(admin, 'logs')).rows.some((l) => l.kind === '接受转让'))
  await op(owner, 'leave')
  assert.equal(await userRole(owner), undefined)
  await assert.rejects(db.file(owner, doc))
  const login = () => db.authenticate('', { op: 'login', account: '副手', password })
  const session = await login(),
    device = await login()
  await db.authenticate(session, { op: 'logoutOthers' })
  assert.equal(await db.userFor(device), undefined)
  const next = await db.authenticate(session, {
    op: 'password',
    current: password,
    password: 'replacement-password',
  })
  assert.equal(await db.userFor(session), undefined)
  assert.equal(await db.userFor(next), admin)
  await assert.rejects(login())
})
test('旧团队与未使用的邀请可迁移，仅受邀注册不允许复用邀请', async (t) => {
  const { db, directory, schema } = await temporaryStore(t)
  const owner = await db.userFor(
    await db.authenticate('', { op: 'register', name: '负责人', account: 'team-owner', password }),
  )
  const space = await db.action(owner, { op: 'team', name: '测试团队' })
  const file = await db.action(owner, { op: 'upload', space, name: '笔记.txt' }, Buffer.from('保留'))
  const invite = await db.action(owner, { op: 'invite', space, role: 'viewer' })
  await db.action(owner, { op: 'setPolicy', space, policy: 'editors', expected: 'internal', revoke: [] })
  const token = await db.action(owner, { op: 'share', id: file, enabled: true, days: 0 })
  // Simulate the original schema with an existing link, only inside this temporary fixture.
  assert.match(schema, /^test_[a-z]+$/)
  const client = new pg.Client({ ...connection, options: '-c search_path=' + schema })
  await client.connect()
  try {
    await client.query(`DROP VIEW cloud_docs;
      ALTER TABLE spaces DROP COLUMN policy;
      ALTER TABLE docs DROP COLUMN limited, DROP COLUMN share_by, DROP COLUMN shared_at, DROP COLUMN share_expires, DROP COLUMN share_id;
      ALTER TABLE members DROP COLUMN joined;
      ALTER TABLE invites DROP COLUMN handle,DROP COLUMN issuer,DROP COLUMN status,DROP COLUMN registered,DROP COLUMN recipient,DROP COLUMN changed`)
  } finally {
    await client.end()
  }
  for (let n = 0; n < 2; n++) {
    const upgraded = await createStore({ connection, directory, schema, inviteOnly: true })
    try {
      assert.equal((await upgraded.file(owner, file)).data.toString(), '保留')
      const info = await upgraded.action(owner, { op: 'teamInfo', space })
      assert.equal(info.rows[0].joined, null)
      assert.equal((await upgraded.state(owner)).spaces.find((s) => s.id === space).policy, 'editors')
      const [legacy] = await upgraded.action(owner, { op: 'shareList', space })
      assert.ok(legacy.live && legacy.handle && !legacy.issuer)
      if (n === 0) continue
      const payload = { op: 'register', account: 'invited', name: '受邀人', password }
      await assert.rejects(upgraded.authenticate('', payload))
      const user = await upgraded.userFor(await upgraded.authenticate('', { ...payload, invite }))
      await assert.rejects(upgraded.authenticate('', { ...payload, account: 'another', invite }))
      assert.equal((await upgraded.state(user)).spaces.length, 1)
      await upgraded.action(user, { op: 'receive', token })
      assert.equal((await upgraded.file(user, file)).data.toString(), '保留')
      await upgraded.action(owner, {
        op: 'setPolicy',
        space,
        expected: 'editors',
        policy: 'managers',
        revoke: [legacy.handle],
      })
      await assert.rejects(upgraded.file(user, file))
      await upgraded.action(user, { op: 'join', token: invite })
      assert.equal((await upgraded.state(user)).spaces[1].role, 'viewer')
    } finally {
      await upgraded.close()
    }
  }
})
