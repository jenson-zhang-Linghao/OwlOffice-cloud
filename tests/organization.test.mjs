import pg from 'pg'
import { connection } from '../server/config.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { temporaryStore } from './fixture.mjs'

test('组织、定向导入、原子调权、空间统计、归档及恢复', async (t) => {
  const { db } = await temporaryStore(t)
  async function register(account) {
    return db.userFor(
      await db.authenticate('', { op: 'register', account, name: account, password: 'test-password' }),
    )
  }
  const owner = await register('负责人'),
    admin = await register('副手'),
    one = await register('林晓'),
    two = await register('张明'),
    other = await register('外部')
  const space = await db.action(owner, { op: 'team', name: '云端研发' })
  const op = (user, op, args = {}, bytes) => db.action(user, { op, space, ...args }, bytes)
  const run = async (user, action, args = {}) => {
    const { proof } = await op(user, action, args)
    assert.ok(proof)
    return op(user, action, { ...args, proof })
  }
  await op(admin, 'join', { token: await op(owner, 'invite', { role: 'editor' }) })
  await op(owner, 'member', { id: admin, role: 'admin' })
  const department = await op(admin, 'unitSave', { kind: 'dept', name: '研发' })
  const sub = await op(admin, 'unitSave', { kind: 'dept', name: '设计', parent: department })
  const group = await op(admin, 'unitSave', { kind: 'group', name: '项目组' })
  await assert.rejects(
    op(owner, 'unitSave', {
      id: department,
      kind: 'dept',
      name: '研发',
      expected: '研发',
      previous: null,
      parent: sub,
    }),
  )
  await assert.rejects(op(owner, 'unitSave', { kind: 'dept', name: '研发' }))
  const another = await db.action(owner, { op: 'team', name: '其他团队' })
  await assert.rejects(
    op(owner, 'unitSave', { kind: 'dept', parent: department, name: '跨空间', space: another }),
  )
  const entries = ['林晓', '张明', '林晓', '负责人', '无此用户', '外部'].map((account, i) => ({
    account,
    role: i === 5 ? 'admin' : 'viewer',
  }))
  const args = { department: sub, group, entries }
  const preview = await op(admin, 'importMembers', args)
  assert.deepEqual(
    preview.rows.map((r) => r.issue),
    ['', '', '重复账号', '已在团队', '账号未注册', '角色无效'],
  )
  await assert.rejects(op(admin, 'importMembers', { ...args, department, proof: preview.proof }))
  assert.equal(await run(admin, 'importMembers', args), 2)
  assert.equal((await db.state(one)).spaces.length, 1)
  const [offer] = (await db.state(one)).offers
  assert.equal(offer.department, '设计')
  await assert.rejects(op(other, 'answerOffer', { id: offer.id, accept: true }))
  await assert.rejects(op(owner, 'renew', { id: offer.id }))
  await assert.rejects(
    op(admin, 'unitDelete', { id: sub, kind: 'dept', expected: '设计', previous: department }),
  )
  for (const user of [one, two])
    await op(user, 'answerOffer', { id: (await db.state(user)).offers[0].id, accept: true })
  await assert.rejects(op(one, 'answerOffer', { id: offer.id, accept: true }))
  const members = async (unit) => (await op(owner, 'teamInfo', { unit })).rows
  assert.equal((await members(group)).length, 2)
  assert.deepEqual((await members(sub))[0].groups, ['项目组'])
  await assert.rejects(op(one, 'organization'))
  await assert.rejects(op(one, 'usage'))
  const bulk = { ids: [one, two], action: 'role', value: 'editor' }
  await assert.rejects(op(one, 'batch', bulk))
  await assert.rejects(op(owner, 'batch', { ...bulk, ids: [admin, one] }))
  await assert.rejects(op(admin, 'batch', { ...bulk, value: 'admin' }))
  const stale = await op(admin, 'batch', bulk)
  await op(owner, 'member', { id: two, role: 'editor' })
  await assert.rejects(op(admin, 'batch', { ...bulk, proof: stale.proof }))
  assert.equal((await members(group)).find((r) => r.id === one).role, 'viewer')
  assert.equal(await run(admin, 'batch', bulk), 1)
  await run(admin, 'batch', { ids: [one], action: 'dept', value: department })
  assert.equal((await members(department)).length, 1)
  await run(admin, 'batch', { ids: [one, two], action: 'drop', value: group })
  assert.equal((await members(group)).length, 0)
  await run(admin, 'batch', { ids: [two], action: 'add', value: group })
  assert.equal((await members(group)).length, 1)
  await op(owner, 'setPolicy', { policy: 'editors', expected: 'internal', revoke: [] })
  const id = await op(one, 'upload', { name: '方案.txt' }, Buffer.from('hello'))
  const trash = await op(one, 'upload', { name: '旧版.md' }, Buffer.from('abc'))
  await op(one, 'delete', { id: trash })
  const usage = await op(admin, 'usage')
  assert.equal(usage.used, 8)
  assert.equal(usage.trash, 3)
  assert.equal(usage.types[0].ext, 'txt')
  assert.equal(usage.people[0].bytes, 5)
  const token = await op(one, 'share', { id, enabled: true })
  await op(other, 'receive', { token })
  const demote = { ...bulk, value: 'viewer' }
  assert.equal((await op(admin, 'batch', demote)).links, 1)
  await run(admin, 'batch', demote)
  await assert.rejects(db.file(other, id))
  const link = await op(owner, 'share', { id, enabled: true })
  const folder = await op(owner, 'create', { name: '目录', template: 'folder' })
  await op(owner, 'setFolder', { id: folder, version: 1, limited: true, entries: [] })
  await assert.rejects(op(admin, 'archive'))
  const old = await op(owner, 'archive')
  const invitation = await op(admin, 'invite', { role: 'editor' })
  await assert.rejects(op(owner, 'archive', { proof: old.proof }))
  await run(owner, 'archive')
  const state = await db.state(owner)
  const expected = state.spaces.find((s) => s.id === space).archived
  assert.ok(expected)
  assert.equal(state.docs.find((d) => d.id === id).role, 'viewer')
  assert.equal((await db.file(admin, id)).data.toString(), 'hello')
  await assert.rejects(db.file(one, folder))
  assert.ok(!(await db.state(one)).docs.find((d) => d.id === folder))
  await assert.rejects(op(other, 'receive', { token: link }))
  await assert.rejects(op(other, 'join', { token: invitation }))
  for (const command of [
    'delete',
    'invite',
    'setPolicy',
    'member',
    'share',
    'batch',
    'restore',
    'purge',
    'movePreview',
    'setFolder',
    'unitSave',
    'create',
  ]) {
    await assert.rejects(
      op(owner, command, {
        ...(command === 'batch' ? bulk : {}),
        id: ['restore', 'purge'].includes(command) ? trash : id,
        name: '新文档',
        template: 'blank.md',
        role: 'editor',
        enabled: true,
      }),
    )
  }
  await assert.rejects(op(owner, 'save', { id, version: 1 }, Buffer.from('cannot write')))
  await assert.rejects(op(admin, 'restoreTeam', { expected }))
  await op(owner, 'restoreTeam', { expected })
  await assert.rejects(op(other, 'receive', { token: link }))
  await assert.rejects(op(other, 'join', { token: invitation }))
  await op(owner, 'save', { id, version: 1 }, Buffer.from('ok'))
  await op(owner, 'restore', { id: trash })
  await op(owner, 'member', { id: two, role: 'remove' })
  assert.equal((await members(group)).length, 0)
  await op(owner, 'unitDelete', { id: group, kind: 'group', expected: '项目组', previous: null })
})

test('200 人批量邀请、跨页选择、分组及权限调整', async (t) => {
  const { db, schema } = await temporaryStore(t)
  const owner = await db.userFor(
    await db.authenticate('', {
      op: 'register',
      name: '负责人',
      account: 'owner',
      password: 'test-password',
    }),
  )
  const space = await db.action(owner, { op: 'team', name: '测试空间' })
  const op = (op, args = {}) => db.action(owner, { op, space, ...args })
  const apply = async (action, args) => {
    const { proof } = await op(action, args)
    return op(action, { ...args, proof })
  }
  assert.match(schema, /^test_[a-z]+$/)
  const client = new pg.Client({ ...connection, options: '-c search_path=' + schema })
  await client.connect()
  try {
    await client.query(`INSERT INTO users(id,account,name)
    SELECT 'test-'||n,'user-'||n,'成员'||n FROM generate_series(1,200) n`)
  } finally {
    await client.end()
  }
  const entries = Array.from({ length: 200 }, (_, i) => ({ account: 'user-' + (i + 1), role: 'viewer' }))
  await assert.rejects(op('importMembers', { entries: [...entries, entries[0]] }))
  assert.equal(await apply('importMembers', { entries }), 200)
  for (let i = 1; i <= 200; i++) {
    const user = 'test-' + i
    const { offers } = await db.state(user)
    await db.action(user, { op: 'answerOffer', id: offers[0].id, accept: true })
  }
  const all = { selectAll: true, basicOnly: true }
  await assert.rejects(op('teamInfo', { selectAll: true }), /超过 200/)
  const ids = await op('teamInfo', all)
  assert.equal(ids.length, 200)
  assert.equal((await op('teamInfo', { ...all, q: 'user-20' })).length, 2)
  assert.equal((await op('teamInfo', { page: 10 })).rows.length, 1)
  const group = await op('unitSave', { kind: 'group', name: '全员组' })
  assert.equal(await apply('batch', { action: 'add', value: group, ids }), 200)
  assert.equal((await op('teamInfo', { unit: group, selectAll: true })).length, 200)
  const dir = await op('create', { template: 'folder', name: '全员资料' })
  const { version, scope } = await op('folderInfo', { id: dir })
  await op('setFolder', {
    id: dir,
    version,
    scope,
    limited: true,
    entries: [],
    units: [{ id: group, level: 'editor' }],
  })
  const pending = await op('batch', { action: 'role', value: 'editor', ids })
  assert.equal(pending.folders.length, 200)
  assert.ok(pending.folders.every((r) => r.role === 'viewer' && r.after === 'editor'))
  assert.equal((await op('inspectDoc', { id: dir })).people.filter((p) => p.role === 'viewer').length, 200)
  assert.equal(await apply('batch', { action: 'role', value: 'editor', ids }), 200)
  assert.equal((await op('teamInfo', { ...all, filter: 'editor' })).length, 200)
  assert.equal((await op('teamInfo', { ...all, filter: 'viewer' })).length, 0)
})
