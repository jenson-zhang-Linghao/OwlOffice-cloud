import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('通过内部链接申请、审批、通知和只读升级', async (t) => {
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
    process.env.ACL_SHOTS ? page.screenshot({ path: '/private/tmp/request-' + n + '.png' }) : null
  try {
    await first.goto(origin)
    await first.locator('.nav.sub').click()
    await menu(first, '文件权限')
    await first.getByLabel('文件访问范围').selectOption('limited')
    await btn(first, '保存权限').click()
    await first.locator('.access-doc').waitFor({ state: 'detached' })
    await second.goto(link)
    await second.getByLabel('申请理由').fill('需要参与评审')
    assert.ok(!(await second.locator('body').innerText()).includes('项目清单'))
    await shot(second, 'gate')
    await btn(second, '提交申请').click()
    await second.getByText(/等待审批/).waitFor()
    await btn(first, '消息通知').click()
    await first.getByText(/权限申请待审批/).click()
    await first.getByText(/需要参与评审/).waitFor()
    await btn(first, '审批').click()
    await first.getByLabel('审批意见').fill('同意评审')
    await shot(first, 'center')
    await btn(first, '批准').click()
    await first.getByText('已批准申请').waitFor()
    await second.goto(origin)
    await btn(second, '消息通知').click()
    await second.getByText(/申请结果待查看/).click()
    await second.getByText(/同意评审/).waitFor()
    await btn(second, '关闭团队管理').click()
    await second.locator('.nav.sub').click()
    await menu(second, '申请编辑权限')
    await btn(second, '提交申请').click()
    await second.getByText(/可编辑权限已提交/).waitFor()
    await btn(first, '刷新申请').click()
    await btn(first, '审批').click()
    await first.getByLabel('审批意见').fill('请补充理由')
    await btn(first, '拒绝').click()
    await first.getByText('已拒绝申请').waitFor()
    await second.goto(link)
    await second.locator('.editor iframe:visible').waitFor()
    assert.match(await second.title(), /只读/)
    await second.goto(origin + '/?requests=' + space)
    await second.getByText(/请补充理由/).waitFor()
    await shot(second, 'result')
  } catch (e) {
    for (const page of [first, second]) console.error((await page.locator('body').innerText()).slice(-450))
    throw e
  }
})
