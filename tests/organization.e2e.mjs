import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('部门、成员组、站内邀请与归档只读', async (t) => {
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

  const id = await act('create', { name: '设计规范.md', template: 'blank.md' })
  await act('create', { name: '产品规划.docx', template: 'blank.docx' })
  const btn = (name, p = first) => p.getByRole('button', { name, exact: true })
  const shot = (n) =>
    process.env.ORG_SHOTS ? first.screenshot({ path: '/private/tmp/cloud-org-' + n + '.png' }) : null
  try {
    await first.goto(origin)
    await first.locator('.nav.sub').click()
    await first.locator('.composer textarea').fill('组织管理')
    await first.locator('.send').click()
    await first.getByTitle('新建部门').click()
    await first.getByLabel('组织名称').fill('体验设计部')
    await btn('保存组织').click()
    await first.getByTitle('体验设计部').waitFor()
    await first.getByTitle('新建成员组').click()
    await first.getByLabel('组织名称').fill('设计评审组')
    await btn('保存组织').click()
    await first.getByTitle('设计评审组').waitFor()
    await btn('批量导入').click()
    await first.getByLabel('导入部门').selectOption({ label: '体验设计部' })
    await first.getByLabel('选择 CSV').setInputFiles({
      name: '团队.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '\ufeff账号,角色\r\n林晓,只读者\r\n外部访客,编辑者\r\n林晓,编辑者\r\n不存在的用户,只读者',
      ),
    })
    await btn('预览导入').click()
    await first.getByText('重复账号').waitFor()
    await shot('preview')
    await btn('确认发送邀请').click()
    await first.getByText(/已发送 2 份站内邀请/).waitFor()
    for (const p of [second, out]) {
      await p.goto(origin)
      await p.locator('.nav.group').filter({ hasText: '团队文档' }).locator('button').nth(1).click()
      await btn(p === second ? '确认加入' : '拒绝', p).click()
      await p.locator('.team-offer').waitFor({ state: 'detached' })
    }
    await second.locator('.readonly').waitFor()
    await first.getByTitle('刷新团队').click()
    await first.getByTitle('设计评审组').click()
    await first.getByLabel('选择 林晓').check()
    await first.getByLabel('调整为').selectOption('editor')
    await shot('team')
    await btn('预览变更（1）').click()
    await first.getByText('只读者 → 编辑者').waitFor()
    await btn('确认变更').click()
    await first.getByText('已更新 1 位成员').waitFor()
    await btn('空间用量').click()
    await first.locator('.usage-summary').waitFor()
    await shot('usage')
    await btn('团队设置').click()
    await btn('归档团队').click()
    await first.locator('.team-banner').filter({ hasText: '团队已归档' }).waitFor()
    await second.goto(origin + '/?file=' + id)
    await second.locator('.editor iframe:visible').waitFor()
    assert.match(await second.title(), /只读/)
    await btn('团队设置').click()
    await btn('恢复团队').click()
    await first.locator('.team-banner').waitFor({ state: 'detached' })
    await second.reload()
    await second.locator('.editor iframe:visible').waitFor()
    assert.doesNotMatch(await second.title(), /只读/)
  } catch (e) {
    console.error(
      (await first.locator('body').innerText()).slice(-500),
      (await second.locator('body').innerText()).slice(-180),
    )
    throw e
  }
})
