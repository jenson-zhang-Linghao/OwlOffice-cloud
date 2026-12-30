import { test } from 'node:test'
import { createServer } from 'node:http'
import { MarkdownBrowser } from '@linghao-ai/markdown-browser'
import { cloudUI } from '../server/mdui.mjs'
import assert from 'node:assert/strict'

test('通过 MarkdownBrowser 操作文档', async (t) => {
  const actions = []
  const store = {
    state: async () => ({
      tags: [{ id: 't', name: '重要' }],
      spaces: [{ name: '我的云文档', id: 'home' }],
      docs: [
        {
          seq: 23,
          id: 'doc',
          role: 'owner',
          size: 123,
          space: 'home',
          name: '工作汇报.docx',
          author: '我',
          changed: Date.now(),
        },
      ],
    }),
    action: async (_, a) => actions.push(a),
  }
  const server = createServer(async (req, res) =>
    (await cloudUI(store, 'u', 'test'))(req, res, () => res.end()),
  )
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const browser = new MarkdownBrowser({ url: 'http://127.0.0.1:' + server.address().port })
  await browser.open('/documents')

  const ref = (label) =>
    Number(browser.markdown.match(new RegExp(label + '.{0,12}?(?:click|submit):(\\d+)'))?.[1])
  assert.ok((await browser.click(ref('添加星标'))).ok)
  assert.equal(actions[0].id, 'doc')
  assert.ok((await browser.submit(ref('新建文件夹'), { title: '测试' })).ok)
  assert.equal(actions[1].name, '测试')
  assert.ok((await browser.submit(ref('搜索'), { query: '工作' })).ok)
  assert.ok((await browser.click(ref('管理'))).ok)
  assert.ok((await browser.submit(ref('重命名'), { newname: '月报' })).ok)
  assert.equal(actions[2].name, '月报.docx')
  assert.ok((await browser.click(ref('管理'))).ok)
  assert.ok((await browser.click(ref('标记为重要'))).ok)
  assert.equal(actions[3].tag, 't')
  assert.ok((await browser.submit(ref('搜索'), { query: '无结果' })).ok)
  assert.match(browser.markdown, /共 0 项/)
})
