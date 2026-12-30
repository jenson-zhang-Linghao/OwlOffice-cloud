import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Layers, PenTool, Megaphone, X, FolderClosed } from 'lucide-react'
import { type Doc, type Space, typeOf, post, inviteKey, sessionChanged } from './core'

export function FileIcon({ doc }: { doc: Pick<Doc, 'name' | 'size'> }) {
  const [kind, , , mark, color] = typeOf(doc)
  if (kind === 'folder') return <FolderClosed size={28} color={color} fill="#ffcd56" strokeWidth={1.5} />
  return (
    <svg className="fileicon" viewBox="0 0 28 32" width="28" height="32" aria-hidden>
      <path fill={color} d="M3 4Q3 1 6 1H18L26 9V28Q26 31 23 31H6Q3 31 3 28Z" />
      <path fill="#fff" opacity=".4" d="M18 1V7Q18 9 20 9H26Z" />
      <path fill="#000" opacity=".1" d="M26 9H19L26 15Z" />
      <rect x=".5" y="10" width="21" height="17" rx="3" fill={color} />
      <rect x=".5" y="10" width="21" height="17" rx="3" fill="#00143a" opacity=".14" />
      {kind === 'xmind' ? (
        <g stroke="white" strokeWidth="1.45" fill="white">
          <path d="M6 18.5H10V14H16M10 18.5V23H16" fill="none" />
          <circle cx="6" cy="18.5" r="1.7" />
          <circle cx="16" cy="14" r="1.3" />
          <circle cx="16" cy="23" r="1.3" />
        </g>
      ) : kind === 'vsdx' ? (
        <g stroke="white" strokeWidth="1.4" fill="none">
          <path d="M4 16L8 13 12 16 8 19Z M12 16H16V20" />
          <rect x="12" y="20" width="7" height="4" rx="1" />
        </g>
      ) : (
        <text
          x="11"
          y="23"
          fontSize={mark.length > 1 ? 8 : 13}
          fontWeight="750"
          fill="#fff"
          textAnchor="middle"
          fontFamily="Arial"
        >
          {mark}
        </text>
      )}
    </svg>
  )
}
export function TeamIcon({ s }: { s: Space }) {
  const Icon = [Layers, Layers, PenTool, Megaphone][s.icon] || Layers
  return (
    <i className={'team-icon team-' + s.icon}>
      <Icon size={13} strokeWidth={2.1} />
    </i>
  )
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
  return (
    <div
      className="veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
export function Drop({
  trigger,
  children,
  align = '',
  className = '',
  title,
}: {
  trigger: ReactNode
  children: ReactNode
  align?: string
  className?: string
  title?: string
}) {
  const [show, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const [up, setUp] = useState(false)
  useEffect(() => {
    if (!show) return
    const dismiss = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggle(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', key)
    }
  }, [show])
  return (
    <div
      className={'drop ' + (show ? 'show ' : '') + className}
      ref={root}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        className="trigger"
        title={title}
        aria-expanded={show}
        onClick={(e) => {
          setUp(e.currentTarget.getBoundingClientRect().bottom > innerHeight - 322)
          toggle(!show)
        }}
      >
        {trigger}
      </button>
      {show && (
        <div className={'menu ' + align + (up ? ' up' : '')} onClick={() => toggle(false)}>
          {children}
        </div>
      )}
    </div>
  )
}
export function Filter({
  value,
  options,
  set,
}: {
  value: string
  options: string[][]
  set: (v: string) => void
}) {
  return (
    <Drop
      className={value ? 'filtered' : ''}
      trigger={
        <>
          {options.find((o) => o[0] === value)?.[1] || options[0][1]}
          <ChevronDown size={14} />
        </>
      }
    >
      {options.map(([id, label]) => (
        <button key={id} onClick={() => set(id)}>
          {label}
          {value === id && <Check size={14} />}
        </button>
      ))}
    </Drop>
  )
}
export function Auth({
  initial,
  display = '',
  done,
  cancel,
  demo,
  inviteOnly,
  reauth = false,
}: {
  initial: string
  display?: string
  done: () => void
  cancel?: () => void
  demo?: boolean
  inviteOnly?: boolean
  reauth?: boolean
}) {
  const [mode, setMode] = useState(initial === 'bind' && inviteOnly && !inviteKey() ? 'login' : initial),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  const invite = inviteKey(),
    allow = !inviteOnly || !!invite
  const title = mode === 'login' ? '登录' : mode === 'bind' ? '绑定账号' : '注册新账号'
  async function submit(body: object) {
    if (busy) return
    if (
      initial === 'bind' &&
      mode !== 'bind' &&
      !confirm('切换账号后，未绑定的体验空间将无法找回。确定继续？')
    )
      return
    setBusy(true)
    try {
      await post('/api/auth', { ...body, invite })
      sessionChanged()
      done()
    } catch (e) {
      setMessage((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const content = (
    <>
      <form
        key={mode}
        onSubmit={(e) => {
          e.preventDefault()
          submit({ op: mode, ...Object.fromEntries(new FormData(e.currentTarget)) })
        }}
      >
        {mode === 'bind' && <p>绑定后保留当前文件和团队，可跨设备登录。</p>}
        {reauth && <p>请重新登录原账号「{display}」，未保存的修改仍保留在此页面。</p>}
        {invite && !reauth && <p className="join-hint">登录后请核对团队和角色，确认后加入。</p>}
        {mode !== 'login' && (
          <label>
            昵称
            <input required name="name" maxLength={24} placeholder="你的名字" defaultValue={display} />
          </label>
        )}
        <label>
          账号
          <input
            autoFocus
            required
            name="account"
            autoComplete="username"
            placeholder="请输入账号"
            defaultValue={reauth ? display : ''}
            readOnly={reauth}
          />
        </label>
        <label>
          密码
          <input
            name="password"
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            placeholder="至少 8 位"
          />
        </label>
        {message && (
          <p role="alert" className="danger">
            {message}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? '请稍候…' : title}
        </button>
      </form>
      {!reauth && (
        <div className="authlinks">
          {allow ? (
            <button
              disabled={busy}
              onClick={() => {
                setMode(mode === 'login' ? (initial === 'bind' ? 'bind' : 'register') : 'login')
                setMessage('')
              }}
            >
              {mode === 'login' ? (initial === 'bind' ? '绑定当前账号' : '注册新账号') : '已有账号，去登录'}
            </button>
          ) : (
            <small>需通过邀请链接注册</small>
          )}
          {!cancel && demo && !invite && (
            <button disabled={busy} onClick={() => submit({ op: 'guest' })}>
              体验示例空间
            </button>
          )}
        </div>
      )}
    </>
  )
  if (reauth)
    return (
      <div className="veil session-lock">
        <section role="dialog" aria-modal="true" className="dialog">
          <h2>请重新登录</h2>
          {content}
        </section>
      </div>
    )
  if (cancel)
    return (
      <Modal title={title} close={cancel}>
        {content}
      </Modal>
    )
  return (
    <div className="signin">
      <div className="signin-brand">
        <img src="/owl.svg" alt="" />
        OwlOffice <span>云文档</span>
      </div>
      <div className="signin-wrap">
        <section className="signin-intro">
          <h1>个人文档与团队协作</h1>
          <p>在一个工作台中整理文件、共享资料、管理团队权限。</p>
          <div className="signin-files" aria-hidden="true">
            <div className="signin-sheet">
              <FileIcon doc={{ name: 'a.xlsx', size: 0 }} />
              <i />
              <i />
              <i />
            </div>
            <div className="signin-slide">
              <FileIcon doc={{ name: 'a.pptx', size: 0 }} />
              <i />
              <i />
              <i />
            </div>
            <div>
              <FileIcon doc={{ name: 'a.docx', size: 0 }} />
              <i />
              <i />
              <i />
            </div>
          </div>
        </section>
        <section className="dialog signin-card">
          <h2>{mode === 'login' ? '登录云文档' : title}</h2>
          {content}
        </section>
      </div>
    </div>
  )
}

export function AccountSettings({ close, done }: { close: () => void; done: () => void }) {
  const [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false)
  async function change(body: object) {
    setBusy(true)
    try {
      await post('/api/auth', body)
      done()
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="账号安全" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const { current, password, again } = Object.fromEntries(new FormData(e.currentTarget))
          if (password !== again) return setMsg('两次输入的新密码不一致')
          change({ op: 'password', current, password })
        }}
      >
        <input
          name="current"
          type="password"
          placeholder="当前密码"
          autoComplete="current-password"
          required
        />
        <input
          name="password"
          type="password"
          placeholder="新密码（至少 8 位）"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
        />
        <input name="again" type="password" placeholder="确认新密码" autoComplete="new-password" required />
        <p>修改密码后，其他设备上的登录会话将失效。</p>
        {msg && (
          <p role="alert" className="danger">
            {msg}
          </p>
        )}
        <button className="primary" disabled={busy}>
          修改密码
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (confirm('只保留当前登录会话？')) change({ op: 'logoutOthers' })
          }}
        >
          退出其他设备
        </button>
      </form>
    </Modal>
  )
}
