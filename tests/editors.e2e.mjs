import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createCloudServer } from '../server/http.mjs'
import { temporaryStore } from './fixture.mjs'

const base = resolve(process.env.OWLOFFICE_ROOT || '..')
const { chromium } = createRequire(resolve(base, 'markdown/package.json'))('playwright-core')
const pdf = createRequire(resolve(base, 'pdf/package.json'))('pdf-lib')

test('云文档在线编辑、写回与重开', async (t) => {
  let browser, server
  t.after(async () => {
    await browser?.close()
    if (server) await new Promise((resolve) => server.close(resolve))
  })
  const { db: store } = await temporaryStore(t)
  server = await createCloudServer(store, {
    demo: true,
    publicOrigin: '',
    dev: process.env.EDITOR_DEV === '1',
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const viewer = await browser.newPage({ viewport: { width: 1360, height: 870 } })
  viewer.setDefaultTimeout(7000)
  const desk = await browser.newPage({ viewport: { width: 1360, height: 870 } })
  desk.context().setDefaultTimeout(12000)
  desk.setDefaultTimeout(7000)
  desk.on('pageerror', (e) => console.log(e.stack?.slice(0, 480)))
  desk.on('console', (msg) => {
    if (msg.type() === 'error') console.log(msg.text().slice(0, 260))
  })
  desk.on('dialog', (dialog) => dialog.accept())
  await desk.goto(origin)
  await desk.getByText('体验示例空间').click()
  await desk.locator('.new').waitFor()
  async function newTab(click) {
    const [tab] = await Promise.all([desk.context().waitForEvent('page'), click()])
    tab.setDefaultTimeout(8000)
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
      if (process.env.EDITOR_SHOTS && name.endsWith('.docx'))
        await tab.screenshot({ path: '/private/tmp/owl-editor-docx.png' })
      const toolbar = name.endsWith('.pptx') ? tab.frameLocator('.office iframe') : tab.locator('.office')
      await toolbar.locator('button[title^="保存"]:visible').first().click()
      await tab.getByText('已保存至云端', { exact: true }).waitFor()
      await back(tab)
    }
  })
  await t.test('文本笔记输入后自动保存', async () => {
    await desk.locator('.new .trigger').click()
    await desk.locator('.new .menu button').filter({ hasText: '文本笔记' }).click()
    await desk.locator('.dialog input').fill('笔记验证')
    const tab = await newTab(() => desk.locator('.dialog .primary').click())
    await tab.locator('textarea.note').fill('自动保存测试')
    await tab.getByText('已保存至云端', { exact: true }).waitFor()
    await tab.reload()
    await tab.locator('.editor[aria-busy="false"]').waitFor()
    assert.equal(await tab.locator('textarea.note').inputValue(), '自动保存测试')
    await back(tab)
  })
  await t.test('浏览器拦截弹窗时可手动打开', async () => {
    await desk.evaluate(() => {
      window.open = () => null
    })
    await desk.getByTitle('设计评审清单.md', { exact: true }).click()
    const tab = await newTab(() => desk.getByText('在新标签页打开', { exact: true }).click())
    await tab.close()
    await desk.reload()
    await desk.locator('.new').waitFor()
  })
  await viewer.goto(origin)
  await viewer.getByText('体验示例空间').click()
  await viewer.locator('.new').waitFor()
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
          await page.locator('.editor iframe:visible, .editor .empty').first().waitFor({ timeout: 12000 })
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
        await page.getByText('已保存至云端', { exact: true }).waitFor()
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
        const id = new URL(url).searchParams.get('file')
        if (ext === 'pdf') {
          const saved = await page.request.get(origin + '/api/file/' + id)
          const output = await pdf.PDFDocument.load(await saved.body())
          assert.equal(output.getPage(0).getRotation().angle, 90)
        }
        const res = await page.request.post(origin + '/api/action', {
          data: { op: 'share', enabled: true, id },
        })
        const { result: token } = await res.json()
        if (process.env.EDITOR_SHOTS)
          await page.screenshot({ path: '/private/tmp/owl-editor-' + ext + '.png' })
        await viewer.goto(origin + '/#share=' + token)
        await viewer.locator('.editor[aria-busy="false"]').waitFor()
        assert.match(await viewer.title(), /只读/)
        assert.equal(await viewer.locator('.edit-head').count(), 0)
        const child = viewer.frameLocator('.editor iframe')
        const canvas = { md: '#preview h1', vsdx: '#viewport', xmind: '#map-canvas', pdf: '#stage' }[ext]
        await child.locator(canvas).waitFor()
        assert.equal(await child.locator(saveSelector).isVisible(), false)
        if (process.env.EDITOR_SHOTS)
          await viewer.screenshot({ path: '/private/tmp/owl-reader-' + ext + '.png' })
        const denied = await viewer.request.post(origin + '/api/action?op=save&id=' + id + '&version=2', {
          data: Buffer.from('blocked'),
          headers: { 'Content-Type': 'application/octet-stream' },
        })
        assert.equal(denied.status(), 403)
      } catch (error) {
        console.log(
          (
            await (page || desk)
              .locator('.editor')
              .innerText({ timeout: 200 })
              .catch(() => '')
          ).slice(0, 200),
        )
        await (page && !page.isClosed() ? page : desk).screenshot({
          path: '/private/tmp/owl-cloud-' + ext + '.png',
        })
        throw error
      } finally {
        await page?.close()
        await desk.bringToFront()
      }
    })
  }
  await t.test('多份文件分别打开，保留工作台搜索和未保存提醒', async () => {
    const search = desk.locator('.search input')
    await search.fill('回写验证')
    const first = await newTab(() => desk.getByTitle('回写验证.md', { exact: true }).click())
    await first.frameLocator('.editor iframe').locator('.cm-content').click()
    await first.keyboard.insertText('继续编辑')
    const second = await newTab(() => desk.getByTitle('回写验证.pdf', { exact: true }).click())
    assert.notEqual(first.url(), second.url())
    await back(second)
    const [prompt] = await Promise.all([first.waitForEvent('dialog'), first.close({ runBeforeUnload: true })])
    assert.equal(prompt.type(), 'beforeunload')
    await prompt.dismiss()
    assert.equal(first.isClosed(), false)
    await back(first)
    assert.equal(await search.inputValue(), '回写验证')
    await search.fill('')
  })
  await t.test('助手在团队空间中新建三种文件', async () => {
    await desk.locator('.nav.sub').first().click()
    for (const [kind, ext] of [
      ['脑图', 'xmind'],
      ['流程图', 'vsdx'],
      ['Markdown', 'md'],
    ]) {
      const title = '测试' + ext
      await desk.locator('.composer textarea').fill('新建' + kind + '「' + title + '」')
      await desk.locator('.send').click()
      await desk
        .locator('.files')
        .getByTitle(title + '.' + ext, { exact: true })
        .waitFor()
    }
  })
  await t.test('通过右侧助手在新标签页打开团队文件', async () => {
    await desk.locator('.composer textarea').fill('打开「测试md.md」')
    const tab = await newTab(() => desk.locator('.send').click())
    assert.match(await tab.title(), /测试md.md/)
    await back(tab)
    assert.equal(await desk.locator('.nav.sub.active').count(), 1)
  })
})
