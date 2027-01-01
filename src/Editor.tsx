import { sheetSession, type Presence } from './sheet/sync'
import { SheetTools } from './sheet/SheetTools'
import type { SheetEditor } from './sheet/engine'
import { frameEditors, mountFrame } from './frame'
import { useEffect, useRef, useState } from 'react'
import { Auth } from './ui'
import { type State, staticDemo, canEdit, ext, fileUrl, sendFile, type Doc, typeOf } from './core'

export function Editor({
  doc,
  me,
  model,
  team,
}: {
  team: boolean
  model: boolean
  doc: Doc
  me: State['me']
}) {
  const sync = useRef<ReturnType<typeof sheetSession> | null>(null)
  const [presence, announce] = useState<Presence>()
  const [sheet, setSheet] = useState<SheetEditor>()
  const host = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(true),
    [status, setStatus] = useState(''),
    [text, setText] = useState(''),
    [url, setUrl] = useState(''),
    [error, setError] = useState('')
  const [locked, lock] = useState(false)
  useEffect(() => {
    let active = true
    if (staticDemo) return
    const expired = () => {
      sessionStorage.removeItem('owl-chat-' + me.id)
      if (active) lock(true)
    }
    const verify = async () => {
      try {
        const res = await fetch('/api/session')
        if (!active) return
        if (!res.ok || (await res.json()).user !== me.id) expired()
        else lock(false)
      } catch {}
    }
    const switched = (e: StorageEvent) => {
      if (e.key === 'owl-session') void verify()
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void verify()
    }, 60000)
    window.addEventListener('focus', verify)
    window.addEventListener('storage', switched)
    window.addEventListener('owl-expired', expired)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', verify)
      window.removeEventListener('storage', switched)
      window.removeEventListener('owl-expired', expired)
    }
  }, [me.id])
  const [busy, setBusy] = useState(false)
  const kind = typeOf(doc)[0],
    writable = canEdit(doc)
  const instance = useRef<{
    destroy: () => void
    exportFile: () => Promise<Blob | undefined>
    committed?: () => void
    dirty?: boolean
  } | null>(null)
  const [recovery, setRecovery] = useState<Blob | null>(null)
  const changed = useRef(false),
    revision = useRef(0),
    version = useRef(doc.version),
    saving = useRef(false)
  const dirty = () => sync.current?.dirty ?? (changed.current || instance.current?.dirty)
  async function save(file?: File) {
    if (!writable || saving.current) return
    const captured = revision.current
    saving.current = true
    setBusy(true)
    setStatus('')
    let blob: Blob | undefined
    try {
      blob = file || (kind === 'txt' ? new Blob([text]) : await instance.current!.exportFile())
      if (!blob) return
      version.current = await sendFile(
        {
          op: 'save',
          ...(staticDemo ? { name: doc.name } : {}),
          id: doc.id,
          version: String(version.current),
        },
        blob,
      )
      instance.current?.committed?.()
      changed.current = captured !== revision.current
      setRecovery(null)
      setStatus(
        changed.current || (frameEditors[kind] && instance.current?.dirty)
          ? ''
          : staticDemo
            ? '已保存至此浏览器'
            : '已保存至云端',
      )
    } catch (e) {
      if (blob) setRecovery(blob)
      setStatus((e as Error).message)
      if (file) throw e
    } finally {
      setBusy(false)
      saving.current = false
    }
  }
  useEffect(() => {
    if (!status || recovery) return
    const timer = window.setTimeout(() => setStatus(''), 1800)
    return () => window.clearTimeout(timer)
  }, [status, recovery])
  // Plain text has no editor toolbar. Coalesce edits and wait for any in-flight write.
  useEffect(() => {
    if (kind !== 'txt' || !changed.current || busy || recovery || locked) return
    const timer = window.setTimeout(() => void save(), 800)
    return () => window.clearTimeout(timer)
  }, [text, busy, recovery, locked])
  useEffect(() => {
    let active = true,
      preview = ''
    const onChange = () => {
      if (sync.current) return
      revision.current++
      changed.current = true
      setStatus('')
    }
    const onSave = async (file: File) => {
      if (!sync.current) return save(file)
      await sync.current.save()
      setStatus('已保存至云端')
    }
    async function load() {
      const res = staticDemo
        ? await (await import('./demo/store')).getFile(doc.id)
        : await fetch(fileUrl(doc.id), { headers: { 'X-Owl-User': me.id } })
      if (!res.ok) throw Error('无法读取文件')
      version.current = Number(res.headers.get('X-File-Version'))
      const file = new File([await res.blob()], doc.name)
      const opts = { locale: 'zh-CN' as const, onSave, onChange, readOnly: !writable }
      const buttons = { new: false, open: false }
      if (kind === 'txt') setText(await file.text())
      else if (frameEditors[kind]) {
        if (!active) return
        const hosted = await mountFrame(host.current!, frameEditors[kind], file, !writable, () => save())
        if (!active) {
          hosted.destroy()
          return
        }
        instance.current = hosted
      } else if (kind === 'image') {
        const type = 'image/' + ext(doc.name).replace(/^jpg$/, 'jpeg')
        if (active) {
          preview = URL.createObjectURL(new Blob([file], { type }))
          setUrl(preview)
        }
      } else if (kind === 'other') throw Error('此格式暂不支持在线预览，请返回工作台下载查看。')
      else {
        const make =
          kind === 'docx'
            ? await import('@owloffice/word').then(async (m) => {
                await import('@owloffice/word/style.css')
                return (el: HTMLElement) => m.createWordEditor(el, { ...opts, topBar: buttons })
              })
            : kind === 'xlsx'
              ? await import('@owloffice/spreadsheet').then(async (m) => {
                  await import('@owloffice/spreadsheet/style.css')
                  return (el: HTMLElement) => m.createSpreadsheet(el, { ...opts, toolbarButtons: buttons })
                })
              : await import('@owloffice/slide').then(
                  (m) => (el: HTMLElement) => m.createSlideEditor(el, opts),
                )
        if (!active) return
        const editor = make(host.current!)
        instance.current = editor
        await editor.open(file)
        if (active && kind === 'xlsx') {
          const engine = editor as SheetEditor
          if (!staticDemo && team && doc.role && ext(doc.name) === 'xlsx') {
            sync.current = sheetSession(engine, doc, me.id, version.current, announce)
          }
          setSheet(engine)
        }
      }
      changed.current = false
      setLoading(false)
    }
    load().catch((e) => {
      setLoading(false)
      setError(e.message || '打开失败')
    })
    function guard(e: BeforeUnloadEvent) {
      if (dirty() || saving.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', guard)
    return () => {
      active = false
      window.removeEventListener('beforeunload', guard)
      sync.current?.close()
      instance.current?.destroy()
      if (preview) URL.revokeObjectURL(preview)
    }
  }, [])
  return (
    <div className="editor" aria-busy={loading || busy} aria-label={doc.name}>
      {sheet && !locked && (
        <SheetTools
          editor={sheet}
          doc={doc}
          model={model}
          presence={presence}
          discard={() => {
            if (confirm('放弃本地未保存的修改并重新加载云端版本？')) {
              sync.current?.discard()
              location.reload()
            }
          }}
        />
      )}
      {presence?.revoked && (
        <div className="sheet-denied" role="alert">
          {presence.status}
        </div>
      )}
      {locked && me.account && (
        <Auth
          initial="login"
          reauth
          display={me.account}
          done={() => {
            lock(false)
            setStatus('登录已恢复，请重新保存')
          }}
        />
      )}
      {locked && !me.account && <div className="toast">体验会话已失效，请保留本地修改</div>}
      {status && (
        <div className="toast" role={recovery ? 'alert' : 'status'}>
          {status}
          {recovery && (
            <button
              className="primary"
              onClick={() => {
                const a = document.createElement('a')
                a.href = URL.createObjectURL(recovery)
                a.download = doc.name
                a.click()
                setTimeout(() => URL.revokeObjectURL(a.href), 30000)
              }}
            >
              下载本地修改
            </button>
          )}
        </div>
      )}
      {error ? (
        <div className="empty">{error}</div>
      ) : kind === 'txt' ? (
        <textarea
          autoFocus
          className="note"
          readOnly={!writable || loading}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setRecovery(null)
            revision.current++
            changed.current = true
            setStatus('')
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
              e.preventDefault()
              if (changed.current) save()
            }
          }}
        />
      ) : kind === 'image' ? (
        url && <img src={url} />
      ) : (
        <div className={frameEditors[kind] ? 'office embedded' : 'office'} ref={host} />
      )}
    </div>
  )
}
