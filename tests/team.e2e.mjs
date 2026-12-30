import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('独立会话完成注册、加入团队、授权、交接与退出', async (t) => {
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
  const password = 'temporary-test-only'
  for (const p of [first, second]) {
    p.setDefaultTimeout(5200)
    p.on('pageerror', (err) => console.error(err.message))
    p.on('dialog', (d) => d.accept())
  }
  const btn = (p, name) => p.getByRole('button', { name, exact: true })
  const register = async (p, name, account) => {
    await btn(p, '注册新账号').click()
    await p.locator('[name=name]').fill(name)
    await p.locator('[name=account]').fill(account)
    await p.locator('[name=password]').fill(password)
    await btn(p, '注册新账号').click()
  }
  const shot = (p, n) =>
    process.env.TEAM_SHOTS ? p.screenshot({ path: '/private/tmp/cloud-team-' + n + '.png' }) : null
  try {
    await first.goto(origin)
    await first.locator('.signin').waitFor()
    await shot(first, 'login')
    await register(first, '张明', 'zhang')
    await first.getByTitle('新建团队').click()
    await first.locator('.dialog input').fill('产品研发部')
    await first.locator('.dialog .primary').click()
    await btn(first, '邀请成员').click()
    await btn(first, '生成邀请链接').click()
    const link = await first.getByLabel('邀请链接', { exact: true }).inputValue()
    assert.ok(link.startsWith(origin + '/#join='))
    await second.goto(link)
    await register(second, '林晓', 'lin')
    await second.getByText('产品研发部', { exact: true }).waitFor()
    await btn(second, '确认加入').click()
    await btn(second, '团队管理').click()
    await second.getByText('张明', { exact: true }).waitFor()
    assert.equal(await btn(second, '邀请管理').count(), 0)
    await btn(second, '关闭团队管理').click()
    await second.locator('.composer textarea').fill('查看我的权限')
    await second.locator('.send').click()
    await second.locator('.bubble').filter({ hasText: '只读者' }).waitFor()
    await second.locator('.composer textarea').fill('查看操作记录')
    await second.locator('.send').click()
    await second.locator('.bubble').filter({ hasText: '没有查看权限' }).waitFor()
    await first.bringToFront()
    await first.getByTitle('刷新团队').click()
    await btn(first, '成员管理').click()
    await first.getByLabel('林晓的角色').selectOption('admin')
    await first.getByText('权限已更新').waitFor()
    await first.waitForFunction(() => document.querySelector('.member-row select')?.value === 'admin')
    await shot(first, 'members')
    await btn(first, '管理').click()
    await btn(first, '转让团队给此成员').click()
    await first.locator('.team-panel [name=password]').fill(password)
    await btn(first, '确认发起转让').click()
    await btn(first, '撤回转让').waitFor()
    await second.reload()
    await second.locator('.nav.sub').click()
    await btn(second, '待确认转让').click()
    await btn(second, '接受转让').click()
    await second.locator('.team-head small').filter({ hasText: '所有者' }).waitFor()
    await btn(second, '操作记录').click()
    await second.getByText('林晓 · 接受转让').waitFor()
    await shot(second, 'logs')
    await first.reload()
    await first.locator('.nav.sub').click()
    await btn(first, '团队管理').click()
    await btn(first, '团队设置').click()
    await btn(first, '退出团队').click()
    await first.getByText('还没有团队，点击右上角新建团队').waitFor()
    await first.getByTitle('账号设置').click()
    await btn(first, '退出登录').click()
    await first.locator('.signin').waitFor()
    await first.locator('[name=account]').fill('zhang')
    await first.locator('[name=password]').fill(password)
    await btn(first, '登录').click()
    await first.locator('.new').waitFor()
    await first.locator('.new .trigger').click()
    await first.locator('.new .menu button').filter({ hasText: 'Markdown' }).click()
    await first.locator('.dialog input').fill('会话验证')
    const [editor] = await Promise.all([
      first.context().waitForEvent('page'),
      first.locator('.dialog .primary').click(),
    ])
    editor.setDefaultTimeout(7000)
    const frame = editor.frameLocator('.editor iframe')
    await frame.locator('.cm-content').click()
    await editor.keyboard.insertText('# 未保存的正文')
    await first.getByTitle('账号设置').click()
    await btn(first, '退出登录').click()
    await editor.locator('.session-lock').waitFor()
    await first.locator('[name=account]').fill('lin')
    await first.locator('[name=password]').fill(password)
    await btn(first, '登录').click()
    await first.locator('.new').waitFor()
    assert.equal(await editor.locator('.session-lock [name=account]').inputValue(), 'zhang')
    await editor.locator('.session-lock [name=password]').fill(password)
    await btn(editor, '登录').click()
    await editor.locator('.session-lock').waitFor({ state: 'hidden' })
    assert.equal(await frame.locator('#preview h1').textContent(), '未保存的正文')
    await frame.locator('.save-button').click()
    await editor.getByText('已保存至云端', { exact: true }).waitFor()
    await editor.close()
  } catch (e) {
    for (const p of [first, second]) console.log((await p.locator('body').innerText()).slice(-330))
    throw e
  }
})
