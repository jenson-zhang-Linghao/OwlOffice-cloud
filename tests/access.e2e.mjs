import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('团队分享中心、外链撤销、目录限制与双向检查', async (t) => {
  let browser, server
  // Close active pages and drain pending HTTP requests before disposing the database.
  t.after(async () => {
    await browser?.close()
    await server?.closeBlocks?.()
    if (server) await new Promise((resolve) => server.close(resolve))
  })
  const { db } = await temporaryStore(t)
  server = await createCloudServer(db, { demo: true, publicOrigin: '' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const first = await browser.newPage(),
    second = await browser.newPage(),
    out = await browser.newPage()
  const register = async (page, name) => {
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => console.error(e.message))
    page.on('dialog', (dialog) => dialog.accept())
    const resp = await page.request.post(origin + '/api/auth', {
      data: { op: 'register', account: name, name, password: 'temporary-password' },
    })
    assert.ok(resp.ok())
    return (await (await page.request.get(origin + '/api/state')).json()).me.id
  }
  const owner = await register(first, '张明')
  await register(second, '林晓')
  await register(out, '外部访客')
  const space = await db.action(owner, { op: 'team', name: '产品研发部' })
  const act = (op, p) => db.action(owner, { op, space, ...p })
  await second.request.post(origin + '/api/action', {
    data: { op: 'join', token: await act('invite', { role: 'editor' }) },
  })
  const folder = await act('create', { name: '产品规划', template: 'folder' })
  const notes = await act('create', { name: '会议笔记.md', template: 'blank.md' })
  const id = await act('create', { name: '需求说明.md', template: 'blank.md', parent: folder })
  const btn = (p, name) => p.getByRole('button', { name, exact: true })
  const shot = (n) =>
    process.env.ACCESS_SHOTS ? first.screenshot({ path: '/private/tmp/owl-access-' + n + '.png' }) : undefined
  async function menu(file, item) {
    const row = first.locator('.file-row').filter({ has: first.getByTitle(file, { exact: true }) })
    await row.getByTitle('更多操作').click()
    await row.locator('.menu').getByText(item, { exact: true }).click()
  }
  try {
    await first.goto(origin)
    await first.locator('.nav.sub').click()
    await btn(first, '团队管理').click()
    await btn(first, '分享管理').click()
    const policy = first.getByLabel('对外分享策略', { exact: true })
    await policy.selectOption('editors')
    await btn(first, '预览变更').click()
    await btn(first, '确认应用策略').click()
    await first.getByText('分享策略已更新').waitFor()
    await btn(first, '关闭团队管理').click()
    await first.getByTitle('产品规划', { exact: true }).click()
    await menu('需求说明.md', '分享')
    await first.getByLabel('有效期', { exact: true }).selectOption('1')
    await btn(first, '创建并复制链接').click()
    const link = await first.locator('input[value*="#share="]').inputValue()
    await first.keyboard.press('Escape')
    await out.goto(link)
    await out.locator('.editor iframe:visible').waitFor()
    await btn(first, '团队管理').click()
    await btn(first, '分享管理').click()
    await first.getByText('需求说明.md', { exact: true }).last().waitFor()
    await first.locator('.share-manager .member-row').waitFor()
    await shot('share')
    await btn(first, '关闭团队管理').click()
    await first.locator('.nav.sub').click()
    await menu('产品规划', '文件夹权限')
    await first.getByLabel('文件夹访问范围').selectOption('limited')
    await first.getByLabel('林晓的文件夹权限').selectOption('viewer')
    await shot('folder')
    await btn(first, '保存权限').click()
    await first.locator('.scope-lock').waitFor()
    assert.equal((await out.request.get(origin + '/api/file/' + id)).status(), 403)
    await second.goto(origin + '/?file=' + id)
    await second.locator('.editor iframe:visible').waitFor()
    assert.match(await second.title(), /只读/)
    await menu('产品规划', '权限检查')
    await first.locator('.access-explain').first().waitFor()
    await shot('review')
    await first.keyboard.press('Escape')
    await btn(first, '团队管理').click()
    await btn(first, '管理').click()
    await first.locator('.member-access summary').click()
    await first.getByText('产品规划 / 需求说明.md', { exact: true }).waitFor()
    await btn(first, '关闭团队管理').click()
    await first.locator('.composer textarea').fill('权限检查「需求说明.md」')
    await first.locator('.send').click()
    await first.locator('.bubble').filter({ hasText: '林晓 · 只读者' }).waitFor()
    const dialogs = []
    first.on('dialog', (d) => dialogs.push(d.message()))
    await first.locator('.composer textarea').fill('把「会议笔记.md」移动到「产品规划」')
    await first.locator('.send').click()
    await first.locator('.bubble').filter({ hasText: '已移至产品规划' }).waitFor()
    assert.ok(dialogs.some((d) => d.includes('林晓 · 编辑者 → 只读者')))
    assert.equal((await db.file(owner, notes)).parent, folder)
    await menu('产品规划', '文件夹权限')
    await first.getByLabel('林晓的文件夹权限').selectOption('')
    await btn(first, '保存权限').click()
    await first.locator('.access-doc').waitFor({ state: 'detached' })
    await second.goto(origin)
    await second.locator('.new').waitFor()
    assert.equal(await second.locator('.file-row').count(), 0)
    await second.locator('.nav.sub').click()
    await second.locator('.composer textarea').fill('查找需求说明')
    await second.locator('.send').click()
    await second.locator('.bubble').filter({ hasText: '没有找到' }).waitFor()
  } catch (e) {
    console.log((await first.locator('body').innerText()).slice(-430))
    throw e
  }
})
