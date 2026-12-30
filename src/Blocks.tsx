import { Fragment, useEffect, useRef, useState } from 'react'
import { Bell, Check, MessageSquare, UserPlus } from 'lucide-react'
import { act, post, request, type Doc, type State } from './core'
import { ShareFile } from './Access'
import { Modal } from './ui'

const verbs = {
  invite: '邀请你协作文档',
  joined: '通过链接加入',
  permission: '调整了你的权限',
  body: '在正文中提及你',
  mention: '在评论中提及你',
  comment: '留下了评论',
  reply: '回复了讨论',
}
type Notice = {
  id: string
  doc: string
  name: string
  title: string
  kind: keyof typeof verbs
  target: string
  created: string
  seen: boolean
}
type Mail = { items: Notice[]; offers: State['offers'] }

export function Notifications({ teams, close }: { teams: () => void; close?: () => void }) {
  const [open, show] = useState(!!close)
  const [only, filter] = useState(false)
  const [access, updateAccess] = useState<{ space: string; name: string; pending: number; unread: number }[]>(
    [],
  )
  const [{ items, offers }, set] = useState<Mail>({ items: [], offers: [] })
  const [error, warn] = useState('')
  const sequence = useRef(0)
  const count =
    items.filter((n) => !n.seen).length +
    offers.length +
    access.reduce((total, r) => total + r.pending + r.unread, 0)
  const list = items.filter((n) => !only || !n.seen)
  const path = '/api/blocks/notifications'
  async function refresh(id?: string) {
    const tick = ++sequence.current
    try {
      const [result, notices] = await Promise.all([
        id ? post(path, { id }) : request(path),
        act({ op: 'requestNotices' }),
      ])
      if (sequence.current === tick) {
        set(result)
        updateAccess(notices)
        warn('')
      }
    } catch (e) {
      warn((e as Error).message)
    }
  }
  useEffect(() => {
    const events = new EventSource('/api/blocks/events')
    events.onmessage = (ev) => {
      if (ev.data === 'logout') {
        events.close()
        location.reload()
      } else void refresh()
    }
    events.onerror = () => {
      if (open) void refresh()
    }
    return () => events.close()
  }, [])
  return (
    <>
      {!close && (
        <button
          className="nav"
          aria-label="消息通知"
          onClick={() => {
            show(true)
            void refresh()
          }}
        >
          <Bell />
          消息通知{count > 0 && <small className="offer-badge">{count}</small>}
        </button>
      )}
      {open && (
        <Modal title="消息通知" close={close || (() => show(false))}>
          <div className="cloud-mail">
            <div>
              <button className="small-button" aria-pressed={!only} onClick={() => filter(false)}>
                全部
              </button>
              <button className="small-button" aria-pressed={only} onClick={() => filter(true)}>
                未读
              </button>
              <button
                className="small-button"
                disabled={!items.some((n) => !n.seen)}
                onClick={() => refresh('all')}
              >
                <Check size={15} />
                文档消息全部已读
              </button>
            </div>
            {access.map((r) => (
              <Fragment key={r.space}>
                {!!r.pending && (
                  <button onClick={() => location.assign('/?requests=' + encodeURIComponent(r.space))}>
                    <Bell size={17} />
                    <span>
                      {r.name} · {r.pending} 条权限申请待审批
                    </span>
                  </button>
                )}
                {!!r.unread && (
                  <button
                    onClick={() => location.assign('/?requests=' + encodeURIComponent(r.space) + '&mine=1')}
                  >
                    <Bell size={17} />
                    <span>
                      {r.name} · {r.unread} 条申请结果待查看
                    </span>
                  </button>
                )}
              </Fragment>
            ))}
            {offers.map((o) => (
              <button
                key={o.id}
                onClick={() => {
                  show(false)
                  teams()
                }}
              >
                <UserPlus size={17} />
                <span>
                  {o.issuer} 邀请你加入「{o.name}」<small>前往团队文档确认</small>
                </span>
              </button>
            ))}
            {list.map((n) => (
              <a
                key={n.id}
                href={'/?' + new URLSearchParams({ file: n.doc, target: n.target, kind: n.kind })}
                target="_blank"
                rel="noopener"
                onClick={() => refresh(n.id)}
              >
                <MessageSquare size={17} />
                <span>
                  <b>{n.name}</b> {verbs[n.kind]}
                  <small>
                    {n.title} · {new Date(n.created).toLocaleString('zh-CN')}
                  </small>
                </span>
                {!n.seen && <i />}
              </a>
            ))}
            {error ? (
              <p>{error}</p>
            ) : (
              !access.length && !list.length && !offers.length && <p>暂无{only && '未读'}消息</p>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}

export function Blocks({ doc, initial, back }: { doc: Doc; initial: State; back: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [data, set] = useState(initial)
  const [dialog, open] = useState('')
  const [error, fail] = useState('')
  const [name, rename] = useState(initial.me.name)
  useEffect(() => {
    if (dialog) document.querySelector<HTMLButtonElement>('.dialog .modal-head button')?.focus()
  }, [dialog])
  const current = data.docs.find((d) => d.id === doc.id && !d.deleted)
  const space = current && data.spaces.find((s) => s.id === current.space)
  const params = new URLSearchParams(location.search)
  params.set('file', doc.id)
  params.set('actor', initial.me.id)
  const close = () => {
    open('')
    fail('')
  }
  async function refresh() {
    const state: State = await request('/api/state')
    if (state.me?.id !== initial.me.id) throw Error('账号已切换，请重新登录')
    set(state)
  }
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (
        event.origin !== location.origin ||
        event.source !== frame.current?.contentWindow ||
        event.data?.type !== 'owl-block'
      )
        return
      const action = event.data.event
      if (action === 'back') back()
      if (action === 'title') document.title = event.data.title + ' · OwlOffice 云文档'
      if (action === 'inbox') open('inbox')
      if (action === 'share' || action === 'profile') {
        refresh()
          .then(() => open(action))
          .catch((e) => fail(e.message))
      }
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [])
  return (
    <>
      <iframe
        title="协同文档"
        className="cloud-block-frame"
        ref={frame}
        src={'/editors/notion/cloud.html?' + params}
      />
      {dialog === 'share' && (
        <Modal title="分享文件" close={close}>
          {current && space ? (
            <ShareFile
              doc={current}
              space={space}
              close={close}
              run={async (a) => {
                const result = await act(a)
                await refresh()
                return result
              }}
              copy={async (text) => {
                await navigator.clipboard.writeText(text)
                fail('链接已复制')
              }}
            />
          ) : (
            <p>当前账号没有此文件的分享权限。</p>
          )}
        </Modal>
      )}
      {dialog === 'inbox' && <Notifications close={close} teams={() => location.assign('/?teams=1')} />}
      {dialog === 'profile' && (
        <Modal title="修改昵称" close={close}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault()
              try {
                await act({ op: 'profile', name })
                close()
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          >
            <input aria-label="昵称" required value={name} onChange={(e) => rename(e.target.value)} />
            <button className="primary">保存</button>
          </form>
        </Modal>
      )}
      {error && (
        <button className="toast" onClick={() => fail('')}>
          {error}
        </button>
      )}
    </>
  )
}
