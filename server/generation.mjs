import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check } from './store.mjs'

const paths = () => {
  const root = resolve(process.env.PPTGEN_ROOT || '../../pptgen')
  return { root, python: process.env.PPTGEN_PYTHON || resolve(root, '.venv/bin/python') }
}
export function hasPptgen() {
  const { python, root } = paths()
  return existsSync(python) && existsSync(resolve(root, 'backend/image2ppt/html_direct_export.py'))
}

export async function modelJSON(instruction, input) {
  check(process.env.DEEPSEEK_API_KEY, '未配置模型', 503)
  try {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
      signal: AbortSignal.timeout(45000),
    })
    if (response.ok) return JSON.parse((await response.json()).choices[0].message.content)
  } catch {}
  check(false, '模型响应异常，请稍后重试', 502)
}

function valid(s, len) {
  return typeof s === 'string' && s.trim().length && s.length <= len && !/[\x00-\x1f|]/.test(s)
}
export function validatePages(pages) {
  check(
    Array.isArray(pages) &&
      pages.length >= 1 &&
      pages.length <= 24 &&
      pages.every(
        (p) =>
          Array.isArray(p) &&
          p.length >= 1 &&
          p.length <= 5 &&
          p.every((v, i) => valid(v, i === 0 ? 32 : 64)),
      ),
    '大纲应为 1–24 页，每页标题限 32 字，最多 4 个要点，每点限 64 字',
    400,
  )
  return pages
}
let running = 0
export async function generatePresentation({ title, pages, ratio, theme }) {
  check(hasPptgen(), '未安装 pptgen，请配置 PPTGEN_ROOT 和 Python 环境', 503)
  check(
    valid(title, 48) &&
      !/[\\\/]/.test(title) &&
      ['16:9', '4:3'].includes(ratio) &&
      ['blue', 'green', 'amber'].includes(theme),
    '请检查演示标题、主题和页面比例',
    400,
  )
  validatePages(pages)
  check(running < 3, '生成任务较多，请稍后重试', 429)
  const { root, python } = paths()
  running++
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(
        python,
        ['-I', '-B', fileURLToPath(new URL('presentation.py', import.meta.url)), root],
        {
          encoding: 'buffer',
          timeout: 30000,
          maxBuffer: 10 * 1024 * 1024,
          env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
        },
        (error, bytes) => {
          if (error || bytes.toString('ascii', 0, 2) !== 'PK')
            reject(
              Object.assign(new Error('生成失败，请检查 pptgen 的 Python 环境和导出模块'), { status: 502 }),
            )
          else resolve(bytes)
        },
      )
      child.stdin.on('error', reject)
      child.stdin.end(JSON.stringify({ title, pages, ratio, theme }))
    })
  } finally {
    running--
  }
}
export async function presentationRequest(store, user, session, a) {
  check(
    typeof a.space === 'string' && (a.parent === null || typeof a.parent === 'string'),
    '请选择保存位置',
    400,
  )
  await store.checkDirectory(user, a.space, a.parent)
  if (a.outline === true) {
    check(
      valid(a.title, 48) &&
        typeof a.brief === 'string' &&
        a.brief.length <= 2000 &&
        Number.isInteger(a.count) &&
        a.count >= 2 &&
        a.count <= 12,
      '请检查主题与页数',
      400,
    )
    const response = await modelJSON(
      '用中文生成演示大纲，只返回 {"pages":[["页标题","要点1","要点2"]]}。严格按 count 生成正文，不含封面。标题不超过24字，每页2至4条具体要点，每条不超过50字。不要用竖线、换行或虚构事实。',
      { title: a.title, brief: a.brief, count: a.count },
    )
    return { pages: validatePages(response?.pages) }
  }
  const bytes = await generatePresentation(a)
  const id = await store.action(
    user,
    { op: 'upload', space: a.space, parent: a.parent, name: a.title.trim() + '.pptx' },
    bytes,
    session,
  )
  return { id }
}
