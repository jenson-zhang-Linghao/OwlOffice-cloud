import { useState } from 'react'
import { canEdit, post, type Doc } from '../core'
import { address, point, type SheetEditor, type Workspace } from './engine'

type Item = {
  ref: string
  ri: number
  ci: number
  text: string
  value: string
  numeric?: number
  formula: boolean
}
type Plan = { answer: string; changes: [string, string][] }

function read(w: Workspace, range: string) {
  const [start, end = start, extra] = range.split(':')
  if (extra !== undefined) throw Error('请输入一块连续区域，例如 A1:C20')
  const a = point(start),
    b = point(end),
    sheet = w.sheet()
  if (b.r < a.r || b.c < a.c || b.r >= sheet.rows.len || b.c >= sheet.cols.len)
    throw Error('区域无效或超出工作表')
  if ((b.r - a.r + 1) * (b.c - a.c + 1) > 5000) throw Error('请将区域缩小到 5000 格以内')
  const items: Item[] = []
  for (let ri = a.r; ri <= b.r; ri++)
    for (let ci = a.c; ci <= b.c; ci++) {
      if (sheet.isCellContentHidden(ri, ci)) throw Error('选区包含受保护的内容')
      const cell = sheet.getCell(ri, ci),
        text = cell?.text ?? '',
        raw = cell?.value ?? text
      const value = String(raw)
      items.push({
        ri,
        ci,
        ref: address(ri, ci),
        text,
        value,
        numeric: typeof raw === 'number' ? raw : undefined,
        formula: text.startsWith('='),
      })
    }
  return items
}
const number = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
function local(items: Item[], prompt: string): Plan {
  const changes: [string, string][] = []
  const fill = prompt.match(
    /(?:空白|空格|空单元格)(?:单元格)?(?:处)?(?:填充|填入|填|补|替换)(?:为|成)?\s*(.+)$/,
  )
  const replace = prompt.match(/^(?:将|把)?(.+?)\s*替换(?:为|成)\s*(.+)$/)
  if (fill || replace || /去除?首尾空格|清理空格|大写|小写/.test(prompt)) {
    for (const { text, formula, ref } of items) {
      if (formula) continue
      let next = text
      if (fill) next = text || fill[1]
      else if (replace) next = text.replaceAll(replace[1], () => replace[2])
      else if (/大写/.test(prompt)) next = text.toUpperCase()
      else if (/小写/.test(prompt)) next = text.toLowerCase()
      else next = text.trim()
      if (next !== text) changes.push([ref, next])
    }
    return {
      answer: changes.length ? '已跳过公式，确认后可用编辑器的撤销按钮回退。' : '没有需要修改的单元格。',
      changes,
    }
  }
  const empty = items.filter((i) => !i.value)
  const groups = new Map<string, string[]>()
  for (const { value, ref } of items)
    if (value) {
      const arr = groups.get(value) || []
      arr.push(ref)
      groups.set(value, arr)
    }
  const duplicates = [...groups].filter(([, refs]) => refs.length > 1)
  if (/重复/.test(prompt)) {
    return {
      answer:
        '重复值共 ' +
        duplicates.length +
        ' 组\n' +
        duplicates
          .slice(0, 15)
          .map(
            ([value, refs]) =>
              value.slice(0, 36) +
              ' · ' +
              refs.slice(0, 8).join('、') +
              (refs.length > 8 ? ' 等 ' + refs.length + ' 格' : ''),
          )
          .join('\n'),
      changes,
    }
  }
  if (/空白|缺失/.test(prompt))
    return {
      answer:
        '空白 ' +
        empty.length +
        ' 格\n' +
        empty
          .slice(0, 30)
          .map((i) => i.ref)
          .join('、') +
        (empty.length > 30 ? ' …' : ''),
      changes,
    }
  if (!/分析|概览|汇总|统计|平均|合计|求和|最大|最小/.test(prompt))
    throw Error('本地支持统计、查重、空白填充、大小写转换和文字替换，例如“将待办替换为已完成”。')
  const nums = items.flatMap((i) => (i.numeric === undefined ? [] : [i.numeric]))
  const sum = nums.reduce((x, y) => x + y, 0)
  const answer = [
    '共 ' + items.length + ' 格，数字 ' + nums.length + ' 格',
    '空白 ' + empty.length + ' 格，重复值 ' + duplicates.length + ' 组',
  ]
  if (nums.length)
    answer.push(
      '合计　' + number(sum),
      '平均　' + number(sum / nums.length),
      '最大　' + number(Math.max(...nums)),
      '最小　' + number(Math.min(...nums)),
    )
  return { answer: answer.join('\n'), changes }
}

function prepare(w: Workspace, items: Item[], changes: Plan['changes']) {
  const map = new Map(items.map((i) => [i.ref, i]))
  if (changes.length > 500) throw Error('一次最多修改 500 格，请缩小区域')
  return changes.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) throw Error('建议格式无效')
    const [ref, next] = entry,
      item = map.get(ref)
    if (!item) throw Error('建议包含超出选区或重复的地址，未修改')
    map.delete(ref)
    const { ri, ci } = item
    if (
      item.formula ||
      !w.canEditCell(ri, ci) ||
      w.sheet().merges.getFirstIncludes(ri, ci) ||
      w.sheet().isRowHidden(ri) ||
      w.sheet().cols.isHidden(ci)
    )
      throw Error(ref + ' 包含公式、合并、隐藏或受保护的内容，未修改')
    const text = String(next)
    if (
      !['string', 'number'].includes(typeof next) ||
      text.length > 500 ||
      /[\x00-\x1f]|^\s*[=+@]/.test(text) ||
      (/^\s*-/.test(text) && !Number.isFinite(Number(text)))
    )
      throw Error('批量写入仅支持普通文本或数字，公式请使用公式助手')
    return { ri, ci, text }
  })
}
export function TableAgent({ editor, doc, model }: { editor: SheetEditor; doc: Doc; model: boolean }) {
  const w = editor.workspace
  const [range, area] = useState(w.selection.range.toString()),
    [prompt, ask] = useState(''),
    [error, fail] = useState('')
  const [plan, show] = useState<Plan & { items: Item[] }>(),
    [busy, wait] = useState(false)
  const writable = canEdit(doc) && !w.isReadOnly()
  async function run(text: string, online = false) {
    fail('')
    show(undefined)
    wait(true)
    try {
      if (w.editing || w.isFormulaEditing()) throw Error('请先完成当前编辑')
      const items = read(w, range)
      if (online && items.length > 200) throw Error('AI 分析一次最多发送 200 格')
      const answer: Plan = online
        ? await post('/api/sheets/agent', {
            id: doc.id,
            range,
            prompt: text,
            values: items.map((i) => [i.ref, i.value.slice(0, 200)]),
          })
        : local(items, text)
      prepare(w, items, answer.changes)
      show({ ...answer, items })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function apply() {
    if (!plan || !writable) return
    try {
      if (w.editing || w.isFormulaEditing() || JSON.stringify(read(w, range)) !== JSON.stringify(plan.items))
        throw Error('选区内容已变化，请重新分析')
      const entries = prepare(w, plan.items, plan.changes)
      if (!w.acceptsInput(entries)) throw Error('内容未通过数据验证')
      editor.writeBatch(entries)
      show({ answer: '已修改 ' + entries.length + ' 格，可使用撤销按钮回退。', items: [], changes: [] })
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <>
      <label>
        处理区域
        <input
          value={range}
          disabled={busy}
          onChange={(e) => {
            area(e.target.value.toUpperCase())
            show(undefined)
            fail('')
          }}
        />
      </label>
      <div className="sa-chips">
        {['统计概览', '查找重复值', '查找空白', ...(writable ? ['空白填 0', '清理空格'] : [])].map((key) => (
          <button
            key={key}
            disabled={busy}
            onClick={() => {
              ask(key)
              void run(key)
            }}
          >
            {key}
          </button>
        ))}
      </div>
      <textarea
        rows={3}
        aria-label="表格任务"
        value={prompt}
        disabled={busy}
        placeholder={writable ? '例如，将待办替换为已完成' : '例如，分析选区'}
        onChange={(e) => {
          ask(e.target.value)
          show(undefined)
          fail('')
        }}
      />
      <div className="sa-actions">
        <button className="sa-primary" disabled={busy || !prompt.trim()} onClick={() => run(prompt)}>
          本地处理
        </button>
        {model && writable && (
          <button disabled={busy || !prompt.trim()} onClick={() => run(prompt, true)}>
            发送给 AI
          </button>
        )}
      </div>
      {model && writable && (
        <small>
          点击「发送给 AI」将把问题和指定区域的值发送给 DeepSeek，每格最多 200 字。请避开敏感数据。
        </small>
      )}
      {busy && <p role="status">正在分析…</p>}
      {error && <p role="alert">{error}</p>}
      {plan && (
        <section className="sa-preview">
          <p>{plan.answer}</p>
          {plan.changes.length > 0 && (
            <>
              <div className="sa-patches">
                {plan.changes.map(([ref, next]) => (
                  <div key={ref}>
                    <b>{ref}</b> {plan.items.find((i) => i.ref === ref)?.text || '空白'} → {next}
                  </div>
                ))}
              </div>
              <button className="sa-primary" disabled={!writable} onClick={apply}>
                确认修改 {plan.changes.length} 格
              </button>
            </>
          )}
        </section>
      )}
    </>
  )
}
