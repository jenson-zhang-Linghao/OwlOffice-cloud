import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'

const fromEditor = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'notion/package.json'))
const { chromium } = fromEditor('playwright-core')
const frame = (page) => page.frameLocator('iframe[title="协同文档"]')
const content = (page) => frame(page).locator('.tiptap[role=textbox]')
const saved = (page) => frame(page).getByRole('status').filter({ hasText: '已保存' }).waitFor()
const button = (scope, name) => scope.getByRole('button', { name, exact: true })

test('Cloud 账号、工作台、双端 Yjs、通知、分享和撤权', { timeout: 90000 }, async (t) => {
  let server, browser
  t.after(async () => {
    await browser?.close()
    await server?.closeBlocks()
    if (server) await new Promise((done) => server.close(done))
  })
  const { db } = await temporaryStore(t)
  server = await createCloudServer(db, { publicOrigin: '', dev: process.env.EDITOR_DEV === '1' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome' })
  const errors = []
  async function account(name) {
    const token = await db.authenticate('', {
      op: 'register',
      name,
      account: name,
      password: 'test-password',
    })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    context.setDefaultTimeout(7000)
    context.on('page', (p) => {
      p.on('pageerror', (e) => {
        errors.push(e.message)
        console.error(e.message)
      })
      p.on('response', (r) => {
        if (r.status() >= 400) console.log('HTTP', r.status(), new URL(r.url()).pathname)
      })
    })
    await context.addCookies([{ name: 'owl_cloud', value: token, url: origin }])
    return { id: await db.userFor(token), token, context, page: await context.newPage() }
  }
  const owner = await account('moon'),
    peer = await account('sun'),
    outside = await account('river')
  const team = await db.action(owner.id, { op: 'team', name: '编辑团队' })
  const op = (user, op, args = {}) => db.action(user.id, { op, space: team, ...args })
  await op(peer, 'join', { token: await op(owner, 'invite', { role: 'editor' }) })
  const desk = owner.page
  await desk.goto(origin)
  await desk.locator('.sidebar').getByText('编辑团队', { exact: true }).click()
  await desk.locator('.new .trigger').click()
  await button(desk, '协同文档').click()
  await desk.getByRole('dialog').locator('input').first().fill('联调文档')
  const [a] = await Promise.all([owner.context.waitForEvent('page'), button(desk, '创建').click()])
  await content(a).waitFor()
  const id = new URL(a.url()).searchParams.get('file')
  const path = '/api/blocks/documents/' + id
  assert.equal((await outside.context.request.get(origin + path)).status(), 403)
  assert.equal((await outside.context.request.get(origin + path + '/versions')).status(), 403)
  await assert.rejects(db.action(owner.id, { op: 'save', id, version: 1 }, Buffer.from('覆盖')))
  await assert.rejects(op(owner, 'rename', { id, name: '联调文档.txt' }))
  const b = peer.page
  let blocked = false
  let cut
  await b.routeWebSocket('**/api/blocks/collab', (route) => {
    if (blocked) return route.close()
    const remote = route.connectToServer()
    cut = async () => {
      blocked = true
      await Promise.all([route.close(), remote.close()])
    }
  })
  await b.goto(a.url())
  await content(b).waitFor()
  await frame(a).locator('.peers .avatar').nth(1).waitFor()
  await Promise.all([content(a).click(), content(b).click()])
  await Promise.all([a.keyboard.insertText('云端甲'), b.keyboard.insertText('云端乙')])
  for (const p of [a, b]) {
    for (const word of ['云端甲', '云端乙']) await content(p).filter({ hasText: word }).waitFor()
  }
  await saved(a)
  await cut()
  await frame(b).getByRole('status').filter({ hasText: '离线' }).waitFor()
  await b.keyboard.press('End')
  await b.keyboard.insertText('离线保留')
  await a.keyboard.press('End')
  await a.keyboard.insertText('在线保留')
  blocked = false
  for (const p of [a, b]) {
    for (const word of ['离线保留', '在线保留']) await content(p).filter({ hasText: word }).waitFor()
  }
  await saved(a)
  await frame(a).getByLabel('文档标题').fill('云端改名')
  await a.keyboard.press('Enter')
  await b.waitForFunction(
    () => document.querySelector('iframe')?.contentDocument?.querySelector('.title')?.value === '云端改名',
  )
  assert.ok(
    (await db.state(peer.id, '云端甲')).docs.some(
      (d) => d.id === id && d.matched && d.name === '云端改名.owd',
    ),
  )
  await op(owner, 'rename', { id, name: '目录改名.owd' })
  await a.waitForFunction(
    () => document.querySelector('iframe').contentDocument.querySelector('.title').value === '目录改名',
  )
  await button(frame(a), '分享').click()
  await a.getByRole('dialog').getByText('团队内链接').waitFor()
  await a.keyboard.press('Escape')
  await a.getByRole('dialog').waitFor({ state: 'hidden' })
  await button(frame(a), '评论').click()
  await button(frame(a), '新建评论').click()
  await frame(a).getByLabel('评论内容').fill('复核 @')
  await frame(a).locator('.picker button').filter({ hasText: 'sun' }).click()
  await button(frame(a), '发布评论').click()
  await saved(a)
  const peerDesk = await peer.context.newPage()
  await peerDesk.goto(origin)
  await button(peerDesk, '消息通知').click()
  const [jump] = await Promise.all([
    peer.context.waitForEvent('page'),
    peerDesk.locator('.cloud-mail a').filter({ hasText: '评论中提及你' }).click(),
  ])
  await frame(jump).locator('.thread.selected').filter({ hasText: '复核' }).waitFor()
  await jump.close()
  await b.reload()
  await content(b).filter({ hasText: '云端乙' }).waitFor()
  await button(frame(a), '关闭面板').click()
  await button(frame(a), '更多操作').click()
  await button(frame(a), '历史版本').click()
  await frame(a).getByLabel('版本名称').fill('云端第一版')
  await button(frame(a), '保存版本').click()
  await frame(a).locator('.version-list button').filter({ hasText: '云端第一版' }).click()
  await frame(a).locator('.preview h1').filter({ hasText: '目录改名' }).waitFor()
  await button(frame(a), '关闭历史版本').click()
  await content(a).click()
  await button(frame(a), '插入图片').click()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  await frame(a)
    .locator('input[type=file]')
    .setInputFiles({ name: '像素.png', mimeType: 'image/png', buffer: png })
  const image = frame(b).locator('.photo img')
  await image.waitFor()
  const asset = await image.getAttribute('src')
  assert.ok(asset.startsWith(path + '/images/'))
  assert.equal((await outside.context.request.get(origin + asset)).status(), 403)
  assert.deepEqual(await (await peer.context.request.get(origin + asset)).body(), png)
  await saved(a)
  await op(owner, 'setPolicy', { policy: 'editors', expected: 'internal', revoke: [] })
  const token = await op(owner, 'share', { id, enabled: true, days: 1 })
  await outside.page.goto(origin + '/#share=' + token)
  await frame(outside.page).locator('.tiptap[contenteditable=false]').waitFor()
  assert.equal((await outside.context.request.get(origin + asset)).status(), 200)
  await op(owner, 'share', { id, enabled: false })
  await content(outside.page).waitFor({ state: 'detached' })
  assert.equal((await outside.context.request.get(origin + asset)).status(), 403)
  const folder = await op(owner, 'create', { name: '受限', template: 'folder' })
  const move = { ids: [id], parent: folder }
  await op(owner, 'move', { ...move, preview: await op(owner, 'movePreview', move) })
  const limit = async (entries) => {
    const info = await op(owner, 'folderInfo', { id: folder })
    await op(owner, 'setFolder', { id: folder, limited: true, version: info.version, entries, revoke: [] })
  }
  await limit([{ id: peer.id, level: 'viewer' }])
  await frame(b).locator('.tiptap[contenteditable=false]').waitFor()
  assert.equal((await peer.context.request.get(origin + path + '/versions')).status(), 403)
  await frame(a).locator('.tiptap > p').last().click()
  await a.keyboard.insertText('仍然可见')
  await content(b).filter({ hasText: '仍然可见' }).waitFor()
  await saved(a)
  await limit([])
  await content(b).waitFor({ state: 'detached' })
  assert.equal((await peer.context.request.get(origin + path)).status(), 403)
  assert.equal(
    (await (await peer.context.request.get(origin + '/api/blocks/notifications')).json()).items.length,
    0,
  )
  await op(owner, 'delete', { id })
  await content(a).waitFor({ state: 'detached' })
  await op(owner, 'restore', { id })
  await a.reload()
  await content(a).filter({ hasText: '仍然可见' }).waitFor()
  await button(frame(a), '更多操作').click()
  await button(frame(a), '历史版本').click()
  await frame(a).locator('.version-list button').filter({ hasText: '云端第一版' }).click()
  await button(frame(a), '恢复此版本').click()
  await button(frame(a), '确认恢复').click()
  await frame(a).locator('.version-screen').waitFor({ state: 'detached' })
  await saved(a)
  assert.equal(await frame(a).locator('.photo').count(), 0)
  assert.equal(await frame(a).getByLabel('文档标题').inputValue(), '目录改名')
  await db.authenticate(owner.token, { op: 'logout' })
  await content(a).waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
