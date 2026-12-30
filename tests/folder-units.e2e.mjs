import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'
const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
test('按部门、成员组授权，检查权限及调动影响', async (t) => {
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
  const editor = await register(second, '林晓')
  const peer = await register(out, '徐宁')
  const space = await db.action(owner, { op: 'team', name: '产品研发部' })
  const act = (op, p) => db.action(owner, { op, space, ...p })

  const batch = async (args) => act('batch', { ...args, proof: (await act('batch', args)).proof })
  for (const user of [editor, peer])
    await db.action(user, { op: 'join', token: await act('invite', { role: 'editor' }) })
  const root = await act('unitSave', { name: '研发', kind: 'dept' })
  const dept = await act('unitSave', { name: '设计', kind: 'dept', parent: root })
  const group = await act('unitSave', { name: '评审会', kind: 'group' })
  await batch({ action: 'dept', ids: [editor, peer], value: dept })
  await batch({ action: 'add', ids: [editor], value: group })
  const folder = await act('create', { name: '设计规范', template: 'folder' })
  const id = await act('create', { name: '内部材料.md', template: 'blank.md', parent: folder })
  const btn = (name) => first.getByRole('button', { name, exact: true })
  const shot = (n) =>
    process.env.ACL_SHOTS ? first.screenshot({ path: '/private/tmp/acl-' + n + '.png' }) : null
  const tab = (label) => first.locator('.subject-tabs button').filter({ hasText: label }).click()
  const menu = async (item) => {
    const row = first.locator('.file-row').filter({ has: first.getByTitle('设计规范', { exact: true }) })
    await row.getByTitle('更多操作').click()
    await row.locator('.menu').getByText(item, { exact: true }).click()
  }
  const save = async () => {
    await btn('保存权限').click()
    await first.locator('.access-doc').waitFor({ state: 'detached' })
  }
  try {
    await first.goto(origin)
    await first.locator('.nav.sub').click()
    await menu('文件夹权限')
    await first.getByLabel('文件夹访问范围').selectOption('limited')
    await tab(/^部门/)
    await first.getByLabel('研发的部门权限').selectOption('viewer')
    await first.getByLabel('研发含下级').check()
    await first.getByText(/2 人只读/).waitFor()
    await shot('dept')
    await tab(/^成员组/)
    await first.getByLabel('评审会的成员组权限').selectOption('editor')
    await first.getByText(/1 人可编辑，1 人只读/).waitFor()
    await tab(/^成员\s*\d/)
    await shot('people')
    await save()
    await second.goto(origin + '/?file=' + id)
    await second.locator('.editor iframe:visible').waitFor()
    assert.doesNotMatch(await second.title(), /只读/)
    await out.goto(origin + '/?file=' + id)
    await out.locator('.editor iframe:visible').waitFor()
    assert.match(await out.title(), /只读/)
    await menu('权限检查')
    await first.locator('.access-source').filter({ hasText: '成员组「评审会」可编辑' }).waitFor()
    await shot('check')
    await first.keyboard.press('Escape')
    await btn('团队管理').click()
    await btn('组织管理').click()
    await first.getByTitle('评审会').waitFor()
    await shot('org')
    await first.getByTitle('评审会').click()
    await first.getByText('文件夹直接授权 · 1 项').waitFor()
    await first.getByLabel('批量操作').selectOption('drop')
    await first.getByLabel('选择 林晓').check()
    await btn('预览变更（1）').click()
    await first.locator('.folder-effects').filter({ hasText: '编辑者 → 只读者' }).waitFor()
    await shot('impact')
    await btn('确认变更').click()
    await first.getByText('已更新 1 位成员').waitFor()
    await btn('关闭团队管理').click()
    await second.reload()
    await second.locator('.editor iframe:visible').waitFor()
    assert.match(await second.title(), /只读/)
    await menu('文件夹权限')
    await first.getByLabel('林晓的文件夹权限').selectOption('deny')
    await save()
    assert.equal((await second.request.get(origin + '/api/file/' + id)).status(), 403)
    assert.equal((await out.request.get(origin + '/api/file/' + id)).status(), 200)
  } catch (e) {
    console.error((await first.locator('body').innerText()).slice(-600))
    throw e
  }
})
