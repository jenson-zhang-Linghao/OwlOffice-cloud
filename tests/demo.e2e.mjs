import { preview } from 'vite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
const base = resolve(process.env.OWLOFFICE_ROOT || '..')
const { chromium } = createRequire(resolve(base, 'markdown/package.json'))('playwright-core')
const pdf = createRequire(resolve(base, 'pdf/package.json'))('pdf-lib')
test('免登录 Demo 在子目录运行，仅在本浏览器保存', async (t) => {
  const remote = process.env.DEMO_URL
  const server = remote ? null : await preview({ mode: 'demo', preview: { host: '127.0.0.1', port: 0 } })
  const origin = remote || 'http://127.0.0.1:' + server.httpServer.address().port + '/OwlOffice-cloud/'
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(async () => {
    await browser.close()
    await server?.close()
  })
  const desk = await browser.newPage({ viewport: { width: 1440, height: 890 } })
  const network = []
  desk.context().setDefaultTimeout(remote ? 45000 : 9000)
  desk.context().on('request', (r) => {
    if (r.method() !== 'GET' || /^\/(api|mdui)\//.test(new URL(r.url()).pathname))
      network.push(r.url().slice(0, 160))
  })
  desk.context().on('response', (r) => {
    if (r.status() >= 400) console.log(r.status(), r.url().slice(0, 160))
  })
  desk.context().on('page', (p) => p.on('pageerror', (e) => console.error(e.message.slice(0, 180))))
  desk.on('dialog', (d) => d.accept())
  await desk.goto(origin)
  await desk.getByTitle('产品需求文档 V2.0.docx', { exact: true }).waitFor()
  if (process.env.DEMO_SHOTS) await desk.screenshot({ path: '/private/tmp/owl-cloud-pages.png' })
  async function newTab(click) {
    const [tab] = await Promise.all([desk.context().waitForEvent('page'), click()])
    tab.setDefaultTimeout(remote ? 45000 : 12000)
    await tab.waitForURL('**/?file=*')
    await tab.locator('.editor[aria-busy="false"]').waitFor()
    assert.equal(await desk.locator('.editor').count(), 0)
    assert.equal(await tab.locator('.app').count(), 0)
    assert.equal(await tab.locator('.edit-head').count(), 0)
    assert.equal(await tab.evaluate(() => window.opener === null), true)
    return tab
  }
  async function back(tab) {
    await tab.close()
    await desk.bringToFront()
  }
  await t.test('文字、表格和演示使用自带工具栏保存', async () => {
    for (const name of ['产品需求文档 V2.0.docx', '项目进度跟踪表.xlsx', '季度工作总结与计划.pptx']) {
      const tab = await newTab(() => desk.getByTitle(name, { exact: true }).click())
      assert.ok((await tab.title()).includes(name))
      const box = await tab.locator('.office').boundingBox()
      assert.equal(box.y, 0)
      assert.equal(box.height, tab.viewportSize().height)
      if (name.endsWith('.xlsx')) {
        await tab.getByRole('button', { name: '表格助手' }).click()
        await tab.getByRole('button', { name: '表格 Agent' }).click()
        await tab.getByRole('button', { name: '统计概览' }).click()
        await tab.locator('.sa-preview').waitFor()
        assert.equal(await tab.locator('.sa-live').count(), 0)
        assert.equal(await tab.getByText('发送给 AI').count(), 0)
      }
      const toolbar = name.endsWith('.pptx') ? tab.frameLocator('.office iframe') : tab.locator('.office')
      if (name.endsWith('.pptx')) {
        await toolbar.locator('#tab-design').click()
        await toolbar.locator('#format-background').click()
        await toolbar.locator('#background-pane [value="pattern"]').click()
        await toolbar.locator('#bg-patterns button').nth(2).click()
      }
      await toolbar.locator('button[title^="保存"]:visible').first().click()
      await tab.getByText('已保存至此浏览器', { exact: true }).waitFor()
      if (name.endsWith('.pptx')) {
        await tab.reload()
        await tab.locator('.editor[aria-busy="false"]').waitFor()
        await toolbar.locator('#tab-design').click()
        await toolbar.locator('#format-background').click()
        await toolbar.locator('#background-pane [value="pattern"]:checked').waitFor()
        assert.equal(await toolbar.locator('#bg-patterns button').nth(2).getAttribute('aria-pressed'), 'true')
      }
      await back(tab)
    }
  })
  await t.test('文本笔记输入后自动保存', async () => {
    await desk.locator('.new .trigger').click()
    await desk.locator('.new .menu button').filter({ hasText: '文本笔记' }).click()
    await desk.locator('.dialog input').fill('笔记验证')
    const tab = await newTab(() => desk.locator('.dialog .primary').click())
    await tab.locator('textarea.note').fill('自动保存测试')
    await tab.getByText('已保存至此浏览器', { exact: true }).waitFor()
    await tab.reload()
    await tab.locator('.editor[aria-busy="false"]').waitFor()
    assert.equal(await tab.locator('textarea.note').inputValue(), '自动保存测试')
    await back(tab)
  })
  for (const [label, ext] of [
    ['Markdown', 'md'],
    ['思维导图', 'xmind'],
    ['流程图', 'vsdx'],
    ['PDF', 'pdf'],
  ]) {
    await t.test(label, async () => {
      let page
      try {
        const name = '回写验证.' + ext
        if (ext === 'pdf') {
          const doc = await pdf.PDFDocument.create()
          doc.addPage().drawText('OwlOffice PDF')
          await desk
            .locator('input[type=file]')
            .setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) })
          page = await newTab(() => desk.getByTitle(name, { exact: true }).click())
        } else {
          await desk.locator('.new .trigger').click()
          await desk.locator('.new .menu button').filter({ hasText: label }).click()
          await desk.locator('.dialog input').fill('回写验证')
          page = await newTab(() => desk.locator('.dialog .primary').click())
        }
        let frame = page.frameLocator('.editor iframe')
        const ready = async () => {
          await page
            .locator('.editor iframe:visible, .editor .empty')
            .first()
            .waitFor({ timeout: remote ? 45000 : 12000 })
          assert.equal(await page.locator('.editor .empty').count(), 0)
        }
        await ready()
        if (ext === 'md') {
          await frame.locator('.cm-content').click()
          await page.keyboard.insertText('# Markdown 保存验证')
          await frame.locator('#preview h1').waitFor()
        }
        if (ext === 'xmind') await frame.locator('#sheets .icon-button').click()
        if (ext === 'vsdx') await frame.locator('[data-action=add-page]').click()
        if (ext === 'pdf') await frame.locator('#rotate-right').click()
        const saveSelector = {
          md: '.ribbon .save-button',
          vsdx: '[data-action=save]',
          xmind: '#save',
          pdf: '#export',
        }[ext]
        await frame.locator(saveSelector).click()
        await page.getByText('已保存至此浏览器', { exact: true }).waitFor()
        const url = page.url()
        await back(page)
        page = await newTab(() => desk.getByTitle(name, { exact: true }).click())
        assert.equal(page.url(), url)
        assert.match(await page.title(), new RegExp(name))
        if (ext === 'md') await page.reload()
        frame = page.frameLocator('.editor iframe')
        await ready()
        if (ext === 'md') assert.equal(await frame.locator('#preview h1').textContent(), 'Markdown 保存验证')
        if (ext === 'vsdx') assert.equal(await frame.locator('[data-page]').count(), 2)
        if (ext === 'xmind') assert.equal(await frame.locator('#sheets .sheet').count(), 2)

        await back(page)
      } catch (e) {
        if (page) console.error((await page.locator('body').innerText()).slice(0, 260))
        await page?.close()
        throw e
      }
    })
  }
  await t.test('示例审批与审计', async () => {
    const btn = (name) => desk.getByRole('button', { name, exact: true })
    await btn('权限审批').click()
    await desk.getByLabel('全选本页').check()
    await btn('批量批准').click()
    await desk.getByText('已批量批准 2 条申请').waitFor()
    await btn('权限审计').click()
    await btn('临时授权').click()
    await btn('提前撤销').first().click()
    await desk.getByText('临时权限已撤销').waitFor()
    await desk.keyboard.press('Escape')
  })
  await t.test('助手、浏览器隔离与重置', async () => {
    await desk.getByText('新建文件夹「工作计划」', { exact: true }).click()
    await desk.getByText(/已在.*新建 工作计划/).waitFor()
    const other = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await other.goto(origin)
    await other.locator('.file-row').first().waitFor()
    assert.equal(await other.getByTitle('笔记验证.txt', { exact: true }).count(), 0)
    if (process.env.DEMO_SHOTS) await other.screenshot({ path: '/private/tmp/owl-cloud-mobile.png' })
    await other.close()
    await desk.bringToFront()
    await desk.getByTitle('演示说明与重置').click()
    await Promise.all([desk.waitForEvent('load'), desk.getByText('重置示例空间', { exact: true }).click()])
    await desk.locator('.file-row').first().waitFor()
    assert.equal(await desk.getByTitle('笔记验证.txt', { exact: true }).count(), 0)
  })
  await t.test('移至回收站后原申请失效', async () => {
    const row = desk.locator('.file-row').filter({ hasText: '产品需求文档 V2.0.docx' })
    await row.hover()
    await row.getByTitle('更多操作').click()
    await desk.locator('.menu button').filter({ hasText: '删除' }).click()
    await desk.locator('.dialog .primary').click()
    await row.waitFor({ state: 'detached' })
    await desk.getByRole('button', { name: '权限审批', exact: true }).click()
    await desk.getByRole('button', { name: '处理记录' }).click()
    await desk.locator('.dialog').getByText('已失效', { exact: true }).waitFor()
  })
  assert.deepEqual(network, [])
})
