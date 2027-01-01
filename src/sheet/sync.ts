import type { Cell } from 'sheet-engine/model/Cell'
import type { RowData } from 'sheet-engine/model/Rows'
import { fileUrl, post, sendFile, type Doc, canEdit } from '../core'
import { address, type Book, type SheetEditor } from './engine'

export type Presence = {
  peers: { name: string; cell: string; sheet: string }[]
  status: string
  conflict?: string
  revoked?: boolean
}
type Snapshot = ReturnType<SheetEditor['serialize']>
class Conflict extends Error {}
const structural = '工作表结构或格式同时发生变化，无法安全合并。'
function data(cell?: Cell) {
  return JSON.stringify([cell?.text ?? '', cell?.text?.startsWith('=') ? null : (cell?.value ?? null)])
}
function cells(sheet: Snapshot[number]) {
  const list = new Map<string, Cell>()
  for (const [r, row] of Object.entries(sheet.rows || {})) {
    for (const [c, cell] of Object.entries((row as RowData).cells || {})) list.set(r + ',' + c, cell)
  }
  return list
}
// Compare editable inputs, not recalculated values. Keep the latest remote workbook
// intact and replay only simple local cell edits with unchanged dependencies on layout.
function layout(book: Snapshot) {
  return JSON.stringify(
    book.map(({ rows, ...sheet }) => {
      const meta: unknown[] = []
      for (const [r, row] of Object.entries(rows || {})) {
        if (r === 'len') continue
        const { cells, ...rest } = row as RowData
        if (Object.keys(rest).length) meta.push([r, rest])
        for (const [c, { text, value, formulaResult, cachedFormula, ...other }] of Object.entries(
          cells || {},
        )) {
          if (Object.keys(other).some((key) => other[key as keyof typeof other] !== undefined))
            meta.push([r, c, other])
        }
      }
      return [sheet, meta]
    }),
  )
}
function merge(base: Snapshot, local: Snapshot, remote: Snapshot, book: Book) {
  if (layout(base) !== layout(local) || remote.length !== base.length) throw new Conflict(structural)
  for (const [index, original] of base.entries()) {
    const incoming = remote[index],
      dest = book.sheets[index]
    if (
      incoming.name !== original.name ||
      incoming.rows?.len !== original.rows?.len ||
      incoming.cols?.len !== original.cols?.len ||
      dest.protected ||
      book.enforceEditLock ||
      book.writeReserved ||
      JSON.stringify(incoming.merges) !== JSON.stringify(original.merges) ||
      JSON.stringify(incoming.dataValidations) !== JSON.stringify(original.dataValidations)
    )
      throw new Conflict(structural)
    const old = cells(original),
      mine = cells(local[index])
    for (const key of new Set([...old.keys(), ...mine.keys()])) {
      const before = old.get(key),
        after = mine.get(key)
      if (data(before) === data(after)) continue
      const [r, c] = key.split(',').map(Number)
      const current = dest.getCell(r, c)
      if (data(current) === data(after)) continue
      if (data(current) !== data(before) || dest.spills.get(r, c))
        throw new Conflict(dest.name + ' · ' + address(r, c) + ' 已被他人修改，本地内容尚未覆盖云端。')
      const next: Cell = { ...current, text: after?.text, value: after?.value }
      delete next.cachedFormula
      delete next.formulaResult
      dest.rows.setCell(r, c, next)
      dest.rows.len = Math.max(dest.rows.len, r + 1)
      dest.cols.len = Math.max(dest.cols.len, c + 1)
    }
  }
}
export function sheetSession(
  editor: SheetEditor,
  doc: Doc,
  user: string,
  version: number,
  notify: (p: Presence) => void,
) {
  const w = editor.workspace,
    controller = new AbortController()
  let base = structuredClone(w.exportJson())
  let peers: Presence['peers'] = [],
    busy = false,
    conflict = '',
    revoked = false,
    applying = false
  let revision = 0,
    dirty = false,
    deadline = 0
  let writable = canEdit(doc)
  const stopped = () => controller.signal.aborted
  const interacting = () =>
    w.editing ||
    w.isFormulaEditing() ||
    w.editorHost.querySelector(':focus.ho-sheet-fx-input') ||
    w.overlayHost.querySelector('dialog[open]')
  const status = (s: string) => {
    if (!stopped()) notify({ peers, status: s, conflict, revoked })
  }
  const caption = () => (writable ? (dirty ? '待同步' : '已同步') : '只读')
  w.onChange((viewOnly) => {
    if (applying || viewOnly || stopped() || !writable) return
    revision++
    dirty = true
    deadline = Date.now() + 650
    status(caption())
  })
  async function pull() {
    const res = await fetch(fileUrl(doc.id), { headers: { 'X-Owl-User': user }, signal: controller.signal })
    if (!res.ok) throw Object.assign(Error('读取失败'), { status: res.status })
    const next = Number(res.headers.get('X-File-Version'))
    const book = await editor.readBook(await res.blob(), controller.signal)
    if (stopped() || interacting()) return false
    const fresh = structuredClone(editor.serialize(book))
    if (dirty) merge(base, w.exportJson(), fresh, book)
    const { sri, sci, eri, eci } = w.selection.range
    const focus = document.activeElement
    const idx = book.sheets.findIndex((s) => s.name === w.sheet().name && s.visibility === 'visible')
    if (idx >= 0) book.setActive(idx)
    applying = true
    try {
      editor.adoptBook(book)
      const s = w.sheet()
      if (idx >= 0 && eri < s.rows.len && eci < s.cols.len) {
        w.selection.setRange(sri, sci, eri, eci, s)
        w.ensureVisible()
        w.render()
        w.emitUi()
      }
      if (focus instanceof HTMLElement && focus.closest('.sa')) focus.focus({ preventScroll: true })
      base = fresh
      version = next
    } finally {
      applying = false
    }
    return true
  }
  async function push() {
    if (interacting() || w.isReadOnly() || stopped()) return false
    const captured = revision
    const file = await editor.exportFile()
    if (captured !== revision || stopped()) return false
    const snapshot = structuredClone(w.exportJson())
    version = await sendFile({ op: 'save', id: doc.id, version: String(version) }, file)
    base = snapshot
    dirty = captured !== revision
    status(caption())
    return !dirty
  }
  async function sync(manual: boolean) {
    if (stopped() || revoked) return false
    const { ri, ci } = w.selection
    try {
      const info = await post('/api/sheets/presence', {
        id: doc.id,
        sheet: w.sheet().name,
        cell: address(ri, ci),
      })
      if (stopped()) return false
      peers = info.peers
      const edit = canEdit(info)
      if (edit !== writable) {
        editor.setReadOnly(!edit)
        writable = edit
        if (!edit && dirty) conflict = '编辑权限已收回，修改未上传。'
      }
      if (!conflict && info.version > version) {
        if (interacting() || !(await pull())) {
          status('等待结束编辑')
          return false
        }
      }
      if (conflict) {
        status('暂停同步')
        return false
      }
      if (writable && (manual || (dirty && Date.now() >= deadline))) {
        status('保存中')
        const saved = await push()
        if (!saved) status(caption())
        return saved
      }
      status(caption())
    } catch (e) {
      const code = (e as { status?: number }).status
      if (stopped()) return false
      if (e instanceof Conflict) {
        conflict = e.message
        status('暂停同步')
      } else if (code === 403 || code === 404) {
        revoked = true
        editor.setReadOnly(true)
        peers = []
        status('文档访问权限已变化，请重新打开')
      } else if (code === 409) status('正在合并')
      else if (code === 413) {
        conflict = (e as Error).message
        status('暂停同步')
      } else status(code === 401 ? '请重新登录' : '连接中断，正在重试')
    }
    return false
  }
  let pending: Promise<boolean> | undefined
  function run(manual = false) {
    if (pending) return pending
    busy = true
    pending = sync(manual).finally(() => {
      pending = undefined
      busy = false
    })
    return pending
  }
  const timer = setInterval(() => {
    if (!busy && !revoked) void run()
  }, 1300)
  void run()
  return {
    get dirty() {
      return dirty || w.hasPendingCellEdit() || w.isFormulaEditing()
    },
    async save() {
      if (pending) await pending
      if (!(await run(true))) throw Error(conflict || '尚未保存，请检查同步状态')
    },
    discard() {
      dirty = false
    },
    close() {
      clearInterval(timer)
      controller.abort()
    },
  }
}
