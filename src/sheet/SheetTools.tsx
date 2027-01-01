import { TableAgent } from './TableAgent'
import type { Presence } from './sync'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Sparkles, X, ArrowRight, Calculator } from 'lucide-react'
import { post, canEdit, type Doc } from '../core'
import {
  address,
  point,
  suggest,
  validateFormula,
  explain,
  focusCell,
  type SheetEditor,
  type Workspace,
} from './engine'
import './sheet.css'

function Formula({ w, doc, model }: { w: Workspace; doc: Doc; model: boolean }) {
  const { range, ri, ci } = w.selection
  const [target, setTarget] = useState(range.multiple() ? address(range.eri + 1, range.sci) : address(ri, ci))
  const [prompt, ask] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [proposal, show] = useState<{
    formula: string
    explanation: string
    preview: string
    before: string
    info?: boolean
  }>()
  const writable = canEdit(doc) && !w.isReadOnly()
  const sheet = w.sheet()
  const selected = range.toString()
  function inspect(formula: string) {
    validateFormula(formula, target)
    const { r, c } = point(target)
    if (r >= sheet.rows.len || c >= sheet.cols.len) throw Error('目标超出工作表范围，请先扩展工作表')
    if (!w.canEditCell(r, c) || sheet.isCellContentHidden(r, c)) throw Error('目标单元格已锁定')
    const result = String(w.engine().evaluateText(sheet, formula))
    if (/^#(REF|VALUE|NAME|NUM|DIV|N\/A|NULL|CIRC|SPILL|ERROR)/.test(result))
      throw Error('试算失败 ' + result + '，请检查引用和函数')
    const cell = sheet.getCell(r, c)
    return { preview: result, before: cell?.text || String(cell?.value ?? '') }
  }
  async function run(text: string, online = false) {
    fail('')
    show(undefined)
    wait(true)
    try {
      if (w.editing || w.isFormulaEditing()) throw Error('请先结束当前单元格的编辑')
      if (text === '解释公式') {
        if (sheet.isCellContentHidden(ri, ci)) throw Error('该单元格的内容受保护')
        const formula = sheet.getCell(ri, ci)?.text || ''
        show({ formula, explanation: explain(formula), info: true, preview: '', before: '' })
      } else {
        if (!writable) throw Error('当前为只读模式')
        const answer = online
          ? await post('/api/formula', { id: doc.id, prompt: text, range: selected, target })
          : suggest(text.trim(), selected)
        show({ ...answer, ...inspect(answer.formula) })
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function apply() {
    if (!proposal || !writable) return
    try {
      const now = inspect(proposal.formula)
      if (
        sheet !== w.sheet() ||
        w.editing ||
        w.isFormulaEditing() ||
        now.before !== proposal.before ||
        now.preview !== proposal.preview
      )
        throw Error('工作表内容已变化，请重新试算')
      const { r, c } = point(target)
      focusCell(w, r, c)
      if (w.selection.ri !== r || w.selection.ci !== c || !w.setCellText(proposal.formula))
        throw Error('未写入，请检查合并区域和数据验证规则')
      show(undefined)
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <>
      <div className="sa-chips">
        {(writable ? ['求和', '平均值', '最大值', '计数', '解释公式'] : ['解释公式']).map((key) => (
          <button
            disabled={busy}
            key={key}
            onClick={() => {
              ask(key)
              void run(key)
            }}
          >
            {key}
          </button>
        ))}
      </div>
      {writable && (
        <>
          <label>
            写入位置
            <input
              disabled={busy}
              value={target}
              onChange={(e) => {
                setTarget(e.target.value.toUpperCase())
                show(undefined)
                fail('')
              }}
            />
          </label>
          <textarea
            disabled={busy}
            aria-label="公式需求"
            value={prompt}
            onChange={(e) => {
              ask(e.target.value)
              show(undefined)
              fail('')
            }}
            placeholder="例如，计算 B2:B30 中大于 0 的合计"
            rows={3}
          />
          <div className="sa-actions">
            <button className="sa-primary" disabled={busy || !prompt.trim()} onClick={() => run(prompt)}>
              生成公式
              <ArrowRight size={14} />
            </button>
            {model && (
              <button disabled={busy || !prompt.trim()} onClick={() => run(prompt, true)}>
                用 AI 生成
              </button>
            )}
          </div>
          {model && <small>仅「用 AI 生成」会将需求和选区、目标地址发送至 DeepSeek。</small>}
        </>
      )}
      {busy && <p role="status">正在试算…</p>}
      {error && <p role="alert">{error}</p>}
      {proposal && (
        <section className="sa-preview">
          <code>{proposal.formula}</code>
          <p>{proposal.explanation}</p>
          {!proposal.info && (
            <>
              <p>
                试算结果　<strong>{proposal.preview || '空值'}</strong>
              </p>
              {proposal.before && (
                <p role="alert">
                  将覆盖 {target} 的原内容　{proposal.before.slice(0, 80)}
                </p>
              )}
              <button className="sa-primary" disabled={!writable} onClick={apply}>
                {proposal.before ? '确认覆盖 ' : '写入 '}
                {target}
              </button>
            </>
          )}
        </section>
      )}
    </>
  )
}
export function SheetTools({
  editor,
  doc,
  model,
  presence,
  discard,
}: {
  presence?: Presence
  discard: () => void
  editor: SheetEditor
  doc: Doc
  model: boolean
}) {
  const w = editor.workspace
  const [online, list] = useState(false)
  const [agent, switchTo] = useState(false)
  const [open, toggle] = useState(false)
  const [, update] = useState(0)
  useEffect(() => {
    let active = true
    w.onUi(() => {
      if (active) update((x) => x + 1)
    })
    const watcher = new MutationObserver(() => update((x) => x + 1))
    watcher.observe(w.editorHost.querySelector('.ho-sheet-ribbon')!, { childList: true })
    return () => {
      active = false
      watcher.disconnect()
    }
  }, [w])
  const title = w.editorHost.querySelector('.ho-sheet-ribbon-title')
  const body = w.editorHost.querySelector('.ho-sheet-body')
  const label = w.sheet().name + ' · ' + w.selection.range.toString()
  return (
    <>
      {title &&
        presence &&
        createPortal(
          <div className="sa-live">
            <button className="sa-toggle" onClick={() => list(!online)} aria-expanded={online}>
              {presence.status} · {presence.peers.length + 1} 人在线
            </button>
            {online && (
              <div className="sa-roster">
                <strong>协同编辑</strong>
                <p>我 · {label}</p>
                {presence.peers.map((p, i) => (
                  <p key={i}>
                    {p.name} · {p.sheet} · {p.cell}
                  </p>
                ))}
                <small>团队工作簿自动同步</small>
              </div>
            )}
          </div>,
          title,
        )}
      {presence?.conflict && (
        <div className="sa-conflict" role="alert">
          {presence.conflict}
          <button
            onClick={async () => {
              const a = document.createElement('a')
              a.download = doc.name.replace(/\.xlsx$/i, '-本地副本.xlsx')
              a.href = URL.createObjectURL(new Blob([await w.exportXlsx()]))
              a.click()
              setTimeout(() => URL.revokeObjectURL(a.href), 10000)
            }}
          >
            保留本地副本
          </button>
          <button onClick={discard}>重新载入云端</button>
        </div>
      )}
      {title &&
        createPortal(
          <button className="sa-toggle" aria-pressed={open} onClick={() => toggle(!open)}>
            <Sparkles size={14} />
            表格助手
          </button>,
          title,
        )}
      {body &&
        open &&
        createPortal(
          <aside className="sa" aria-label="表格助手" onKeyDown={(e) => e.stopPropagation()}>
            <header>
              <button className="sa-tab" aria-pressed={!agent} onClick={() => switchTo(false)}>
                <Calculator size={15} />
                公式助手
              </button>
              <button className="sa-tab" aria-pressed={agent} onClick={() => switchTo(true)}>
                <Sparkles size={15} />
                表格 Agent
              </button>
              <button aria-label="关闭助手" onClick={() => toggle(false)}>
                <X size={16} />
              </button>
            </header>
            <strong className="sa-selection" title={label}>
              {label}
            </strong>
            {agent ? (
              <TableAgent key={label} editor={editor} doc={doc} model={model} />
            ) : (
              <Formula key={label} w={w} doc={doc} model={model} />
            )}
          </aside>,
          body,
        )}
    </>
  )
}
