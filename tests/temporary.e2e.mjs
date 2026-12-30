import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('设置期限、批量审批、审计筛选与提前撤销', async (t) => {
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
    second = await browser.newPage()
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
  const editor = await register(second, '林晓')

  const space = await db.action(owner, { op: 'team', name: '产品研发部' })
  const act = (op, p) => db.action(owner, { op, space, ...p })

  await db.action(editor, { op: 'join', token: await act('invite', { role: 'editor' }) })
  const id = await act('create', { name: '项目清单.md', template: 'blank.md' })
  const link = origin + '/?file=' + id
  const btn = (page, name) => page.getByRole('button', { name, exact: true })
  async function menu(page, label) {
    const row = page.locator('.file-row').filter({ hasText: '项目清单.md' })
    await row.getByTitle('更多操作').click()
    await row.locator('.menu').getByText(label, { exact: true }).click()
  }
  const shot = (page, n) =>
    process.env.ACL_SHOTS ? page.screenshot({ path: '/private/tmp/temp-' + n + '.png' }) : null

  try {
    const other = await act('create', { name: '评审会.md', template: 'blank.md' })
    const info = await act('fileInfo', { id: other })
    await act('setFile', { id: other, scope: info.scope, version: info.version, entries: [], limited: true })
    await first.goto(origin)
    await first.locator('.nav.sub').click()
    await menu(first, '文件权限')
    await first.getByLabel('文件访问范围').selectOption('limited')
    await first.getByLabel('林晓的文件权限').selectOption('viewer')
    await first.getByLabel('林晓的授权期限').selectOption('168')
    await shot(first, 'file')
    await btn(first, '保存权限').click()
    await first.locator('.access-doc').waitFor({ state: 'detached' })
    await menu(first, '文件权限')
    await first.getByText(/到期恢复随组织/).waitFor()
    await btn(first, '保存权限').click()
    await first.locator('.access-doc').waitFor({ state: 'detached' })
    await second.goto(origin)
    await second.locator('.nav.sub').click()
    await menu(second, '申请编辑权限')
    await second.getByLabel('申请时长').selectOption('24')
    await btn(second, '提交申请').click()
    await second.getByText(/等待审批/).waitFor()
    await second.goto(origin + '/?file=' + other)
    await second.getByLabel('申请时长').selectOption('1')
    await btn(second, '提交申请').click()
    await second.getByText(/等待审批/).waitFor()
    await btn(first, '团队管理').click()
    await btn(first, '权限审批').click()
    await first.getByLabel('全选本页').check()
    await first.getByLabel('批量批准时长').selectOption('1')
    await first.getByLabel('批量审批意见').fill('评审期间使用')
    await shot(first, 'batch')
    await btn(first, '批量批准').click()
    await first.getByText('已批量批准 2 条申请').waitFor()
    await second.goto(link)
    await second.locator('.editor iframe:visible').waitFor()
    assert.doesNotMatch(await second.title(), /只读/)
    await btn(first, '权限审计').click()
    await first.getByLabel('审计类型').selectOption('review')
    await first.getByLabel('搜索审计记录').fill('评审期间使用')
    await first.locator('.permission-audit article').nth(1).waitFor()
    await shot(first, 'audit')
    await btn(first, '24 小时内到期').click()
    const row = first.locator('.permission-audit article').filter({ hasText: '项目清单.md' })
    await row.waitFor()
    await shot(first, 'active')
    await row.getByText('提前撤销').click()
    await first.getByText('临时权限已撤销').waitFor()
    assert.equal((await second.request.get(origin + '/api/file/' + id)).status(), 403)
    await btn(first, '已回收').click()
    await first.getByText(/张明 · 撤销临时权限/).waitFor()
  } catch (e) {
    for (const page of [first, second]) console.error((await page.locator('body').innerText()).slice(-550))
    throw e
  }
})
