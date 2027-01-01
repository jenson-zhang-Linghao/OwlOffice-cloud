import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { createCloudServer } from '../server/http.mjs'
import { hasPptgen } from '../server/generation.mjs'
import { temporaryStore } from './fixture.mjs'

const { chromium } = createRequire(resolve(process.env.OWLOFFICE_ROOT || '..', 'markdown/package.json'))(
  'playwright-core',
)
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
test('云端演示生成和电子表格', { timeout: 120000 }, async (t) => {
  const previousKey = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'isolated-test'
  t.after(() => {
    if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = previousKey
  })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    const sent = JSON.parse(JSON.parse(options.body).messages[1].content)
    calls.push(sent)
    const proposal = sent.title
      ? {
          pages: [
            ['背景', '示例一'],
            ['目标', '示例二'],
          ],
        }
      : sent.target
        ? { formula: '=SUM(B1:C1)', explanation: '示例公式' }
        : { answer: '建议修改', changes: [[sent.prompt === '范围外' ? 'Z9' : 'B2', '8']] }
    return Response.json({ choices: [{ message: { content: JSON.stringify(proposal) } }] })
  })
  let server, browser
  t.after(async () => {
    await Promise.all(browser?.contexts().map((context) => context.close()) || [])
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
    context.setDefaultTimeout(9000)
    context.on('page', (p) =>
      p.on('pageerror', (e) => {
        errors.push(e.message)
        console.error(e.message)
      }),
    )
    await context.addCookies([{ name: 'owl_cloud', value: token, url: origin }])
    return { id: await db.userFor(token), context, page: await context.newPage() }
  }
  const owner = await account('moon'),
    peer = await account('sun'),
    other = await account('river')
  const team = await db.action(owner.id, { op: 'team', name: '编辑团队' })
  const op = (user, op, args = {}) => db.action(user.id, { op, space: team, ...args })
  await op(peer, 'join', { token: await op(owner, 'invite', { role: 'editor' }) })
  const desk = owner.page
  await desk.goto(origin)
  await desk.locator('.sidebar').getByText('编辑团队', { exact: true }).click()
  await t.test('pptgen 大纲生成，写入团队目录并在新标签页打开', { skip: !hasPptgen() }, async () => {
    const denied = await other.context.request.post(origin + '/api/presentation', {
      headers: { 'x-owl-user': other.id },
      data: { space: team, parent: null, title: '拒绝' },
    })
    assert.equal(denied.status(), 403)
    await desk.locator('.new .trigger').click()
    await button(desk, '生成 PPT').click()
    await desk.getByLabel('演示主题').fill('项目汇报')
    await desk.getByText('使用 AI 起草大纲').click()
    await desk.getByLabel('正文页数').selectOption('2')
    await button(desk, '起草大纲').click()
    await desk.waitForFunction(() =>
      document.querySelector('.ppt-builder textarea')?.value.includes('示例一'),
    )
    await desk.getByLabel('正文大纲').fill('目标 | 本季度需求\n计划 | 里程碑')
    const [tab] = await Promise.all([
      owner.context.waitForEvent('page'),
      button(desk, '生成 3 页 PPT').click(),
    ])
    await tab.waitForURL('**/?file=*')
    await tab.locator('.editor[aria-busy=false] .office iframe').waitFor()
    const id = new URL(tab.url()).searchParams.get('file')
    const saved = await db.file(peer.id, id)
    assert.equal(saved.name, '项目汇报.pptx')
    const files = unzipSync(saved.data)
    assert.match(strFromU8(files['ppt/slides/slide3.xml']), /里程碑/)
    await tab.frameLocator('iframe').locator('button[title^=保存]:visible').first().click()
    await tab.getByText('已保存至云端').waitFor()
    await tab.close()
  })
  const id = await op(owner, 'create', { name: '经营数据.xlsx', template: 'blank.xlsx' })
  const url = origin + '/?file=' + id
  const a = await owner.context.newPage(),
    b = peer.page
  async function open(page) {
    await page.goto(url)
    await page.locator('.editor[aria-busy=false]').waitFor()
    if (await page.locator('.editor .empty').count())
      throw Error(await page.locator('.editor .empty').innerText())
    await button(page, '表格助手').waitFor()
    await button(page, '表格助手').click()
    await page.locator('.sa').waitFor()
  }
  const fx = (p) => p.locator('#ho-sheet-formula-input')
  async function formula(page, text, target) {
    await page.getByLabel('写入位置').fill(target)
    await page.getByLabel('公式需求').fill(text)
    await button(page, '生成公式').click()
    await page.locator('.sa-preview').waitFor()
  }
  const save = (p) => p.locator('.office button[title^=保存]:visible').first().click()
  await t.test('公式试算、循环引用保护、确认写入和重开', async () => {
    await open(a)
    await a.getByLabel('公式需求').fill('求和 A1:A5')
    await button(a, '生成公式').click()
    await a.locator('.sa [role=alert]').filter({ hasText: '引用了目标' }).waitFor()
    await formula(a, '求和 B1:B10', 'A1')
    assert.equal(await a.locator('.sa-preview code').textContent(), '=SUM(B1:B10)')
    assert.equal(await fx(a).inputValue(), '')
    if (process.env.EDITOR_SHOTS) await a.screenshot({ path: '/private/tmp/office-agent.png' })
    await button(a, '写入 A1').click()
    assert.equal(await fx(a).inputValue(), '=SUM(B1:B10)')
    await button(a, '解释公式').click()
    await a.locator('.sa-preview').filter({ hasText: '数字求和' }).waitFor()
    await save(a)
    await a.getByText('已保存至云端').waitFor()
    await open(b)
    assert.equal(await fx(b).inputValue(), '=SUM(B1:B10)')
  })
  const settled = async (p) => p.locator('.sa-live button').filter({ hasText: '已同步' }).waitFor()
  await t.test('双端在线，并发修改不同单元格后自动合并', async () => {
    await a.locator('.sa-live button').filter({ hasText: '2 人在线' }).click()
    await a.locator('.sa-roster').filter({ hasText: 'sun' }).waitFor()
    await a.locator('.sa-live button').click()
    await Promise.all([formula(a, '=5', 'B1'), formula(b, '=7', 'C1')])
    await Promise.all([button(a, '写入 B1').click(), button(b, '写入 C1').click()])
    await Promise.all([settled(a), settled(b)])
    await Promise.all(
      [a, b].map(async (p) => {
        await p.waitForFunction(() =>
          document.querySelector('.sa-live button')?.textContent.includes('已同步'),
        )
        await p.waitForTimeout(1700)
        await formula(p, '求和 B1:C1', 'D1')
        assert.equal(await p.locator('.sa-preview strong').innerText(), '12')
      }),
    )
    const saved = unzipSync((await db.file(owner.id, id)).data)
    const xml = strFromU8(saved['xl/worksheets/sheet1.xml'])
    assert.match(xml, /<f>5<\/f>/)
    assert.match(xml, /<f>7<\/f>/)
  })
  await t.test('同一单元格冲突不静默覆盖', async () => {
    await Promise.all([formula(a, '=9', 'E1'), formula(b, '=11', 'E1')])
    await Promise.all([button(a, '写入 E1').click(), button(b, '写入 E1').click()])
    const conflicted = await Promise.any(
      [a, b].map(async (p) => {
        await p.locator('.sa-conflict').waitFor()
        return p
      }),
    )
    assert.match(await conflicted.locator('.sa-conflict').innerText(), /E1/)
    conflicted.once('dialog', (d) => d.accept())
    await Promise.all([conflicted.waitForEvent('load'), button(conflicted, '重新载入云端').click()])
    await settled(conflicted)
  })
  await t.test('团队降为只读、撤权和越权访问', async () => {
    const presence = (u) =>
      u.context.request.post(origin + '/api/sheets/presence', {
        headers: { 'x-owl-user': u.id },
        data: { id, tab: crypto.randomUUID(), sheet: 'Sheet', cell: 'A1' },
      })
    assert.equal((await presence(other)).status(), 403)
    const limit = async (entries) => {
      const { scope, version } = await op(owner, 'fileInfo', { id })
      return op(owner, 'setFile', { id, scope, version, limited: true, entries, units: [], revoke: [] })
    }
    await limit([{ id: peer.id, level: 'viewer' }])
    await b.locator('.sa-live button').filter({ hasText: '只读' }).waitFor()
    assert.equal(await b.getByLabel('公式需求').count(), 0)
    await assert.rejects(op(peer, 'save', { id, version: 1 }))
    await limit([])
    await b.locator('.sheet-denied').waitFor()
    assert.equal((await presence(peer)).status(), 403)
    await assert.rejects(db.file(peer.id, id))
  })
  await t.test('表格 Agent 分析、预览批量修改与撤销', async () => {
    if (!(await a.locator('.sa').count())) await button(a, '表格助手').click()
    await button(a, '表格 Agent').click()
    await a.getByLabel('处理区域').fill('B1:C1')
    await button(a, '统计概览').click()
    await a
      .locator('.sa-preview')
      .filter({ hasText: /合计\s*12/ })
      .waitFor()
    await a.getByLabel('处理区域').fill('B2:C3')
    await a.getByLabel('表格任务').fill('空白填 6')
    await button(a, '本地处理').click()
    await button(a, '确认修改 4 格').waitFor()
    assert.equal(await a.locator('.sa-patches div').count(), 4)
    if (process.env.EDITOR_SHOTS) await a.screenshot({ path: '/private/tmp/office-table.png' })
    await button(a, '确认修改 4 格').click()
    await button(a, '统计概览').click()
    await a
      .locator('.sa-preview')
      .filter({ hasText: /合计\s*24/ })
      .waitFor()
    await a.locator('button[data-act=undo]:visible').first().click()
    await button(a, '查找空白').click()
    await a.locator('.sa-preview').filter({ hasText: '空白 4 格' }).waitFor()
    await settled(a)
  })
  await t.test('模拟模型响应，限制选区、保护原值、验证公式最小上下文', async () => {
    await a.getByLabel('表格任务').fill('范围外')
    await button(a, '发送给 AI').click()
    await a.locator('.sa [role=alert]').filter({ hasText: '超出选区' }).waitFor()
    assert.equal(calls.at(-1).values.length, 4)
    await a.getByLabel('表格任务').fill('建议')
    await button(a, '发送给 AI').click()
    await button(a, '确认修改 1 格').waitFor()
    await button(a, '查找空白').click()
    await a.locator('.sa-preview').filter({ hasText: '空白 4 格' }).waitFor()
    await button(a, '公式助手').click()
    await a.getByLabel('写入位置').fill('G1')
    await a.getByLabel('公式需求').fill('合计前两项')
    await button(a, '用 AI 生成').click()
    await a.locator('.sa-preview code').waitFor()
    assert.deepEqual(Object.keys(calls.at(-1)).sort(), ['prompt', 'range', 'target'])
    assert.equal(await a.locator('.sa-preview strong').innerText(), '12')
  })
  assert.deepEqual(errors, [])
})
