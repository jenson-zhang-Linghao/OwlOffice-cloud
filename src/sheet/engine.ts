import type { Spreadsheet } from '@owloffice/spreadsheet'
import type { Workspace } from 'sheet-engine/ui/workspace/Workspace'
export type Book = Workspace['workbook']
export type SheetEditor = Spreadsheet & {
  workspace: Workspace
  writeBatch: (entries: { ri: number; ci: number; text: string }[]) => void
  readBook: (file: Blob, signal: AbortSignal) => Promise<Book>
  serialize: (book: Book) => ReturnType<Workspace['exportJson']>
  adoptBook: (book: Book) => void
}
export type { Workspace }
export function address(r: number, c: number) {
  let s = ''
  for (let i = c + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s
  return s + (r + 1)
}
export function point(s: string) {
  const m = s
    .trim()
    .toUpperCase()
    .match(/^([A-Z]{1,3})([1-9]\d{0,6})$/)
  if (!m) throw Error('请输入 A1 格式的单元格地址')
  const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1,
    r = Number(m[2]) - 1
  if (c >= 16384 || r >= 1048576) throw Error('超出 Excel 范围')
  return { r, c }
}
export function focusCell(w: Workspace, r: number, c: number) {
  w.selection.set(r, c, w.sheet())
  w.ensureVisible()
  w.render()
  w.emitUi()
}
const ops: [RegExp, string, string][] = [
  [/平均|均值|AVERAGE/i, 'AVERAGE', '计算数值平均值，忽略空白和文本'],
  [/最大|MAX/i, 'MAX', '返回最大值'],
  [/最小|MIN/i, 'MIN', '返回最小值'],
  [/非空|COUNTA/i, 'COUNTA', '统计非空单元格数量'],
  [/计数|个数|COUNT/i, 'COUNT', '统计包含数字的单元格数量'],
  [/求积|乘积|PRODUCT/i, 'PRODUCT', '计算各个数值的乘积'],
  [/求和|总和|合计|加总|SUM/i, 'SUM', '对指定范围内的数字求和'],
]
export function explain(text: string) {
  if (!text.startsWith('=')) throw Error('请先选中包含公式的单元格')
  const names = [...text.toUpperCase().matchAll(/([A-Z][A-Z.0-9]*)\s*\(/g)].map((m) => m[1])
  const more: Record<string, string> = {
    IF: '根据条件选择返回值',
    IFERROR: '发生错误时返回备用值',
    SUMIF: '按条件求和',
    COUNTIF: '按条件计数',
    VLOOKUP: '在首列查找并返回同行指定列的值',
    ROUND: '按指定位数四舍五入',
    SUMIFS: '按多个条件求和',
  }
  return (
    [...new Set(names)]
      .map((name) => name + ' · ' + (ops.find((o) => o[1] === name)?.[2] || more[name] || '请检查函数参数'))
      .join('\n') || '按运算符优先级计算表达式，$ 固定行或列。'
  )
}
const references = /\b[A-Z]{1,3}\d+(?:\s*[:：至到]\s*[A-Z]{1,3}\d+)?/gi
export function suggest(prompt: string, selection: string) {
  if (prompt.startsWith('=')) return { formula: prompt, explanation: explain(prompt) }
  const refs = (prompt.toUpperCase().match(references) || []).map((s) =>
    s.replace(/[至到：]/g, ':').replace(/\s/g, ''),
  )
  const source = refs[0] || selection
  const condition = prompt.match(
    /(>=|<=|>|<|大于等于|小于等于|大于|小于|超过|不少于|等于)\s*(-?\d+(?:\.\d+)?%?)/,
  )
  if (condition) {
    const symbols: Record<string, string> = {
      大于: '>',
      小于: '<',
      超过: '>',
      不少于: '>=',
      等于: '=',
      大于等于: '>=',
      小于等于: '<=',
    }
    const criteria = (symbols[condition[1]] || condition[1]) + condition[2]
    const fn = /计数|多少|个数|COUNT/i.test(prompt)
      ? 'COUNTIF'
      : /求和|总和|合计|SUM/i.test(prompt)
        ? 'SUMIF'
        : ''
    if (fn)
      return {
        formula:
          '=' +
          fn +
          '(' +
          source +
          ',"' +
          criteria +
          '"' +
          (fn === 'SUMIF' && refs[1] ? ',' + refs[1] : '') +
          ')',
        explanation: '仅处理满足 ' + criteria + ' 的单元格',
      }
  }
  if (refs.length === 2) {
    const op = /增长率|涨幅/.test(prompt)
      ? 'growth'
      : /除以|比率|占比/.test(prompt)
        ? '/'
        : /乘/.test(prompt)
          ? '*'
          : /减|差值/.test(prompt)
            ? '-'
            : /加/.test(prompt)
              ? '+'
              : ''
    if (op)
      return {
        formula:
          op === 'growth'
            ? '=IFERROR((' + refs[1] + '-' + source + ')/' + source + ',0)'
            : '=' + source + op + refs[1],
        explanation: op === 'growth' ? '以第一个值为基数计算增长率，出错返回 0' : '计算两个引用的值',
      }
  }
  const match = ops.find(([pattern]) => pattern.test(prompt))
  if (!match || condition)
    throw Error('请写明计算方法，例如“对 B2:B20 中大于 0 的值求和”，也可直接输入公式。')
  return {
    formula: '=' + match[1] + '(' + (refs.length ? refs.join(',') : source) + ')',
    explanation: match[2],
  }
}
export function validateFormula(formula: string, target: string) {
  if (
    !formula.startsWith('=') ||
    formula.length < 2 ||
    formula.length > 1000 ||
    /[\[\]{}!|\\\x00-\x1f]|(?:WEBSERVICE|HYPERLINK|RTD|DDE|CALL|EXEC|REGISTER|IMAGE|INDIRECT)\s*\(/i.test(
      formula,
    )
  )
    throw Error('只支持当前工作表内的常规公式')
  const dest = point(target)
  for (const ref of formula
    .replace(/"[^"]*"/g, '')
    .replaceAll('$', '')
    .match(references) || []) {
    const [first, last = first] = ref.split(/\s*:\s*/)
    const a = point(first),
      b = point(last)
    if ((Math.abs(a.r - b.r) + 1) * (Math.abs(a.c - b.c) + 1) > 200000)
      throw Error('单个引用范围不能超过 20 万格')
    if (
      dest.r >= Math.min(a.r, b.r) &&
      dest.r <= Math.max(a.r, b.r) &&
      dest.c >= Math.min(a.c, b.c) &&
      dest.c <= Math.max(a.c, b.c)
    )
      throw Error('公式引用了目标单元格，请更换写入位置')
  }
}
