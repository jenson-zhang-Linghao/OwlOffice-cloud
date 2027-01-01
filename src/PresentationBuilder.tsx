import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { post } from './core'

const sample =
  '背景与目标 | 当前面临的挑战 | 希望达成的目标\n实施方案 | 关键任务 | 负责人和协作方式\n下一步计划 | 时间安排 | 验收标准'
export function PresentationBuilder({
  space,
  parent,
  location,
  model,
  generate,
}: {
  space: string
  parent: string | null
  location: string
  model: boolean
  generate: (input: object) => Promise<void>
}) {
  const [title, setTitle] = useState(''),
    [outline, setOutline] = useState(''),
    [count, setCount] = useState(5),
    [brief, setBrief] = useState(''),
    [theme, setTheme] = useState('blue'),
    [ratio, setRatio] = useState('16:9'),
    [busy, wait] = useState(''),
    [error, fail] = useState('')
  const pages = outline
    .trim()
    .split(/\n/)
    .filter((l) => l.trim())
    .map((line) => line.split(/[|｜]/).map((v) => v.trim()))
  const payload = { space, parent, title: title.trim() }
  async function run(draft: boolean) {
    if (busy) return
    fail('')
    wait(draft ? '正在拟定大纲…' : '正在生成…')
    try {
      if (draft) {
        const result = await post('/api/presentation', { ...payload, outline: true, brief, count })
        setOutline(result.pages.map((p: string[]) => p.join(' | ')).join('\n'))
      } else await generate({ ...payload, pages, theme, ratio })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait('')
    }
  }
  return (
    <form
      className="ppt-builder"
      onSubmit={(e) => {
        e.preventDefault()
        void run(false)
      }}
    >
      <input
        autoFocus
        required
        placeholder="演示主题，也是文件名"
        aria-label="演示主题"
        value={title}
        maxLength={48}
        onChange={(e) => setTitle(e.target.value)}
      />
      {model && (
        <details>
          <summary>使用 AI 起草大纲</summary>
          <input
            aria-label="演示要求"
            placeholder="受众、目标和重点"
            value={brief}
            maxLength={2000}
            onChange={(e) => setBrief(e.target.value)}
          />
          <div>
            <select aria-label="正文页数" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {Array.from({ length: 11 }, (_, i) => (
                <option key={i} value={i + 2}>
                  {i + 2} 页正文
                </option>
              ))}
            </select>
            <button
              disabled={!!busy || !title.trim()}
              type="button"
              className="small-button"
              onClick={() => run(true)}
            >
              起草大纲
            </button>
          </div>
          <p>点击起草会将主题与要求发送给 DeepSeek，并替换下方大纲。</p>
        </details>
      )}
      <div>
        <strong>正文大纲</strong>
        <button type="button" disabled={!!busy} onClick={() => setOutline(sample)}>
          填入示例
        </button>
      </div>
      <textarea
        aria-label="正文大纲"
        required
        rows={7}
        placeholder={sample}
        value={outline}
        onChange={(e) => setOutline(e.target.value)}
      />
      <p>每行一页，用 | 分隔标题和要点。每页最多 4 个要点，另加一页封面。</p>
      <div>
        <select aria-label="配色" value={theme} onChange={(e) => setTheme(e.target.value)}>
          <option value="blue">深海蓝</option>
          <option value="green">松石绿</option>
          <option value="amber">琥珀橙</option>
        </select>
        <select aria-label="画面比例" value={ratio} onChange={(e) => setRatio(e.target.value)}>
          <option>16:9</option>
          <option>4:3</option>
        </select>
      </div>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      <div>
        <p>保存到 {location}</p>
        <button disabled={!!busy || !pages.length || !title.trim()} className="primary">
          <Sparkles size={15} />
          {busy || '生成 ' + (pages.length + 1) + ' 页 PPT'}
        </button>
      </div>
    </form>
  )
}
