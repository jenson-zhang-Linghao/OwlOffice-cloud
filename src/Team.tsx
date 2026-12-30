import { RequestCenter } from './Requests'
import { Organization, Usage, ArchiveControl } from './Organization'
import { ShareManager, MemberAccess } from './Access'
import { useEffect, useState } from 'react'
import {
  ClipboardCheck,
  Network,
  ChartPie,
  X,
  UsersRound,
  Link2,
  Settings2,
  History,
  Search,
  ShieldCheck,
  ArrowRightLeft,
  RefreshCw,
} from 'lucide-react'
import {
  act,
  roles,
  formatSize,
  type Role,
  type Member,
  type Space,
  type State,
  sessionChanged,
  post,
} from './core'
import { Auth, Modal, TeamIcon } from './ui'

type Invite = {
  id: string
  role: Role
  issuer: string | null
  direct: string | null
  recipient: string | null
  expires: number
  status: 'declined' | 'pending' | 'revoked' | 'expired' | 'used'
}
type Log = { id: string; name: string; created: number; kind: string; detail: string }
type Info = {
  manage: boolean
  name: string
  icon: number
  description: string
  role: Role
  rows: (Member | Invite | Log)[]
  more: boolean
  transfer?: { id: string; sender: string; target: string; name: string }
}
type Page = 'org' | 'usage' | 'shares' | 'members' | 'invites' | 'settings' | 'logs' | 'requests'
const tabs = [
  ['members', '成员管理', UsersRound],
  ['org', '组织管理', Network],
  ['invites', '邀请管理', Link2],
  ['requests', '权限审批', ClipboardCheck],
  ['shares', '分享管理', ShieldCheck],
  ['logs', '操作记录', History],
  ['usage', '空间用量', ChartPie],
  ['settings', '团队设置', Settings2],
] as const
const options = (keys: Role[]) =>
  keys.map((r) => (
    <option key={r} value={r}>
      {roles[r]}
    </option>
  ))
const time = (v: number | null) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '未知')
const capabilities = {
  owner: '全部文档权限、成员与管理员管理、团队转让、彻底删除和跨空间移出',
  admin: '编辑文档、按策略分享、管理普通成员及邀请、修改团队资料和查看记录',
  editor: '查看、下载、新建、编辑、移动、删除和恢复团队文档。实际权限受文件、目录和分享策略限制',
  viewer: '查看和下载团队文档，不能修改文件',
}
const events = [
  '创建团队',
  '组织调整',
  '批量邀请',
  '拒绝邀请',
  '批量调权',
  '归档团队',
  '恢复团队',
  '修改团队',
  '生成邀请',
  '撤销邀请',
  '加入团队',
  '退出团队',
  '调整权限',
  '移除成员',
  '撤销分享',
  '创建分享',
  '分享策略',
  '文件夹权限',
  '文件权限',
  '申请权限',
  '批准申请',
  '拒绝申请',
  '撤回申请',
  '批量批准',
  '批量拒绝',
  '临时授权',
  '权限到期',
  '撤销临时权限',
  '替换临时权限',
  '临时权限失效',
  '申请失效',
  '移动文件',
  '彻底删除',
  '发起转让',
  '接受转让',
  '拒绝转让',
  '撤回转让',
]
export function TeamPanel({
  space,
  me,
  close,
  refresh,
  left,
  bind,
  initial = 'members',
}: {
  space: Space
  me: State['me']
  close: () => void
  refresh: () => Promise<State>
  left: () => void
  bind: () => void
  initial?: Page | 'myRequests' | 'permissionAudit'
}) {
  const [tab, setTab] = useState<Page>(
      initial === 'myRequests' || initial === 'permissionAudit' ? 'requests' : initial,
    ),
    [page, setPage] = useState(0),
    [q, setQ] = useState(''),
    [filter, setFilter] = useState(''),
    [days, setDays] = useState(0)
  const [info, setInfo] = useState<Info>(),
    [rev, bump] = useState(0),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    [feedback, show] = useState('')
  const [role, setRole] = useState<Role>('viewer'),
    [url, setUrl] = useState('')
  const [selected, select] = useState<Member>(),
    [links, setLinks] = useState<{ name: string; id: string }[]>(),
    [revoke, setRevoke] = useState(false),
    [transfer, setTransfer] = useState(false)
  const manage = space.role === 'owner' || space.role === 'admin',
    owner = space.role === 'owner',
    editable = manage && !space.archived
  const reset = () => {
    select(undefined)
    setLinks(undefined)
    setRevoke(false)
    setTransfer(false)
    setErr('')
    show('')
  }
  function changeTab(t: Page) {
    reset()
    setUrl('')
    setInfo(undefined)
    setTab(t)
    setPage(0)
    setQ('')
    setDays(0)
    setFilter('')
  }
  useEffect(() => {
    if (
      (!manage && !['settings', 'members', 'requests'].includes(tab)) ||
      (space.archived && ['invites', 'shares'].includes(tab))
    )
      changeTab('members')
  }, [manage, tab])
  useEffect(() => {
    let active = true
    setInfo(undefined)
    const timer = setTimeout(
      () => {
        act({
          op: 'teamInfo',
          space: space.id,
          tab,
          page,
          q,
          filter,
          since: days ? Date.now() - days * 86400000 : 0,
        })
          .then((v: Info) => {
            if (!active) return
            if (page && !v.rows.length) setPage(page - 1)
            else setInfo(v)
          })
          .catch((e) => {
            if (active) setErr(e.message)
          })
      },
      q ? 180 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [tab, page, q, filter, days, space.id, space.role, rev])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') selected ? reset() : close()
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  })
  useEffect(() => {
    if (!selected) return
    let active = true
    act({ op: 'access', space: space.id, id: selected.id })
      .then((v) => {
        if (active) setLinks(v)
      })
      .catch((e) => {
        if (active) setErr(e.message)
      })
    return () => {
      active = false
    }
  }, [selected, space.id])
  async function run(op: string, params: object = {}, msg = '已更新') {
    if (busy) return
    if (!me.account) return bind()
    setBusy(true)
    setErr('')
    show('')
    try {
      const result = await act({ op, space: space.id, ...params })
      reset()
      if (op === 'invite' || op === 'renew') {
        setUrl(location.origin + '/#join=' + result)
        setPage(0)
      }
      if (op === 'revoke') setUrl('')
      if (op === 'leave') {
        left()
        await refresh()
        return
      }
      show(msg)
      bump((n) => n + 1)
      await refresh()
    } catch (e) {
      setErr((e as Error).message)
      void refresh().catch(() => {})
    } finally {
      setBusy(false)
    }
  }
  const pending = info?.transfer
  const isTarget = pending?.target === me.id
  function member(m: Member) {
    const control = editable && m.id !== me.id && m.role !== 'owner' && (owner || m.role !== 'admin')
    return (
      <div className="member-row" key={m.id}>
        <span className="member-icon">{m.name.slice(0, 1)}</span>
        <div className="team-name">
          <strong>
            {m.name}
            {m.id === me.id ? '（我）' : ''}
          </strong>
          <small>
            {[m.account || 'ID ' + m.id.slice(0, 8), m.department, ...m.groups].filter(Boolean).join(' · ')}
          </small>
        </div>
        <small className="joined">{time(m.joined)} 加入</small>
        {control ? (
          <select
            disabled={busy}
            aria-label={m.name + '的角色'}
            value={m.role}
            onChange={(e) => {
              const next = e.target.value as Role
              if (
                confirm(
                  '将「' +
                    m.name +
                    '」从' +
                    roles[m.role] +
                    '调整为' +
                    roles[next] +
                    '？\n' +
                    capabilities[next] +
                    (m.role === 'admin' ? '。其未使用的邀请将失效。' : '') +
                    (next === 'viewer' || (next === 'editor' && space.policy === 'managers')
                      ? '\n该成员创建且不再符合策略的外链将被撤销。'
                      : ''),
                )
              )
                run('member', { id: m.id, expected: m.role, role: next }, '权限已更新')
            }}
          >
            {options(owner && m.bound ? ['admin', 'editor', 'viewer'] : ['editor', 'viewer'])}
          </select>
        ) : (
          <span className={'role-chip role-' + m.role}>{roles[m.role]}</span>
        )}
        <div className="team-tools">
          {(manage || m.id === me.id) && (
            <button
              onClick={() => {
                reset()
                select(m)
              }}
            >
              {control ? '管理' : '详情'}
            </button>
          )}
        </div>
      </div>
    )
  }
  function detail(m: Member) {
    const canRemove =
      !space.archived && m.id !== me.id && m.role !== 'owner' && (owner || (manage && m.role !== 'admin'))
    return (
      <div className="stack team-detail">
        <button onClick={reset}>← 返回成员列表</button>
        <h2>
          {m.name} · {roles[m.role]}
        </h2>
        <small>{m.account || m.id}</small>
        <p>{capabilities[m.role]}</p>
        <MemberAccess space={space.id} id={m.id} />
        <strong>已领取的团队文件分享 · {links?.length ?? '…'}</strong>
        {links?.map((l) => (
          <span key={l.id}>{l.name}</span>
        ))}
        {canRemove && links && (
          <>
            <p>
              移除后会清除该成员的文件和文件夹权限、已领取的分享授权，撤销其创建的外链。文件保留在团队中，其他有效链接仍可能被再次领取。
            </p>
            {!!links.length && (
              <label>
                <input type="checkbox" checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />{' '}
                同时撤销这些文件的分享链接，影响其他接收者
              </label>
            )}
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (
                  confirm(
                    '确定从「' +
                      space.name +
                      '」移除「' +
                      m.name +
                      '」？' +
                      (revoke ? '其他接收者也将无法使用这些链接。' : ''),
                  )
                )
                  run(
                    'member',
                    { id: m.id, role: 'remove', expected: m.role, revokeLinks: revoke },
                    '已移除成员',
                  )
              }}
            >
              移出团队
            </button>
          </>
        )}
        {owner &&
          !space.archived &&
          m.id !== me.id &&
          m.bound &&
          !pending &&
          (!transfer ? (
            <button onClick={() => setTransfer(true)}>
              <ArrowRightLeft size={15} />
              转让团队给此成员
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const password = new FormData(e.currentTarget).get('password')
                run('transfer', { id: m.id, password }, '已发起转让，等待对方确认')
              }}
            >
              <p>对方接受后将成为所有者，你将成为管理员。</p>
              <input
                type="password"
                name="password"
                required
                placeholder="输入当前账号密码"
                autoComplete="current-password"
              />
              <button className="primary" disabled={busy}>
                确认发起转让
              </button>
            </form>
          ))}
      </div>
    )
  }
  return (
    <div
      className="veil team-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section role="dialog" aria-label="团队管理" aria-modal="true" className="team-panel dialog">
        <div className="team-head">
          <TeamIcon s={space} />
          <div className="team-name">
            <h2>{space.name}</h2>
            <small>
              {roles[space.role]} · {space.people} 位成员 · {formatSize(space.used)} / 1 GB
              {space.archived ? ' · 已归档' : ''}
              {space.sample ? ' · 示例团队' : ''}
            </small>
          </div>
          <button
            className="icon"
            title="刷新团队"
            onClick={() => {
              setErr('')
              bump((v) => v + 1)
              void refresh().catch((e) => setErr(e.message))
            }}
          >
            <RefreshCw />
          </button>
          <button className="icon" title="关闭团队管理" onClick={close}>
            <X />
          </button>
        </div>
        <nav>
          {tabs
            .filter(
              ([k]) =>
                k === 'members' ||
                k === 'settings' ||
                k === 'requests' ||
                (manage && (!space.archived || !['shares', 'invites'].includes(k))),
            )
            .map(([k, label, Icon]) => (
              <button key={k} aria-current={tab === k} onClick={() => changeTab(k)}>
                <Icon size={16} />
                {k === 'requests' && !manage ? '我的申请' : label}
              </button>
            ))}
        </nav>
        <div className="team-body scroll">
          {err && (
            <p role="alert" className="danger">
              {err}
            </p>
          )}
          {feedback && (
            <p className="feedback" role="status">
              {feedback}
            </p>
          )}
          {!me.account && (
            <p className="team-banner">
              绑定正式账号后可管理团队与邀请。 <button onClick={bind}>设置账号</button>
            </p>
          )}
          {!!space.archived && (
            <p className="team-banner">团队已归档，成员仅可查看和下载原本有权访问的文件。</p>
          )}
          {pending && (
            <div className="team-banner">
              {isTarget
                ? '你收到团队所有权转让，接受后原所有者将成为管理员。'
                : '等待 ' + pending.name + ' 接受所有权转让'}
              {(isTarget ? ['accept', 'reject'] : ['cancel']).map((decision) => (
                <button
                  key={decision}
                  disabled={busy}
                  onClick={() => {
                    if (confirm('确定执行此交接操作？')) run('respondTransfer', { id: pending.id, decision })
                  }}
                >
                  {{ accept: '接受转让', reject: '拒绝', cancel: '撤回转让' }[decision]}
                </button>
              ))}
            </div>
          )}
          {selected ? (
            detail(selected)
          ) : (
            <>
              {(tab === 'members' || tab === 'logs') && (
                <div className="team-filters">
                  <label>
                    <Search size={16} />
                    <input
                      value={q}
                      onChange={(e) => {
                        setPage(0)
                        setQ(e.target.value)
                      }}
                      placeholder={tab === 'logs' ? '搜索操作者或操作内容' : '搜索成员'}
                    />
                  </label>
                  <select
                    aria-label="筛选"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value)
                      setPage(0)
                    }}
                  >
                    <option value="">{tab === 'logs' ? '全部操作' : '全部角色'}</option>
                    {tab === 'logs'
                      ? events.map((t) => <option key={t}>{t}</option>)
                      : options(['owner', 'admin', 'editor', 'viewer'])}
                  </select>
                  {tab === 'logs' && (
                    <select
                      aria-label="时间范围"
                      value={days}
                      onChange={(e) => {
                        setDays(+e.target.value)
                        setPage(0)
                      }}
                    >
                      <option value="0">全部时间</option>
                      <option value="7">近 7 天</option>
                      <option value="30">近 30 天</option>
                    </select>
                  )}
                  {tab === 'members' && editable && (
                    <button className="primary" onClick={() => changeTab('invites')}>
                      邀请成员
                    </button>
                  )}
                </div>
              )}
              {tab === 'requests' && (
                <RequestCenter
                  initialAudit={initial === 'permissionAudit'}
                  initialMine={initial === 'myRequests'}
                  key={rev}
                  space={space.id}
                  manage={manage}
                  refresh={refresh}
                />
              )}
              {tab === 'org' && manage && <Organization key={rev} space={space} refresh={refresh} />}
              {tab === 'usage' && manage && <Usage key={rev} space={space} />}
              {tab === 'invites' && editable && (
                <>
                  <div className="team-filters">
                    <select
                      aria-label="邀请角色"
                      value={role}
                      onChange={(e) => {
                        setRole(e.target.value as Role)
                        setUrl('')
                        show('')
                      }}
                    >
                      {options(['viewer', 'editor'])}
                    </select>
                    <button className="org-link" onClick={() => changeTab('org')}>
                      前往批量导入
                    </button>
                    <button
                      disabled={busy}
                      className="primary"
                      onClick={() => run('invite', { role }, '邀请链接已生成，请及时复制')}
                    >
                      生成邀请链接
                    </button>
                  </div>
                  {url && (
                    <div className="team-filters">
                      <input readOnly aria-label="邀请链接" value={url} onFocus={(e) => e.target.select()} />
                      <button
                        className="primary"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(url)
                            show('已复制')
                          } catch {
                            setErr('请手动复制邀请链接')
                          }
                        }}
                      >
                        复制链接
                      </button>
                    </div>
                  )}
                  <p>每个链接限一人使用，24 小时有效。重新生成后，原链接失效。</p>
                </>
              )}
              {!info && !err && <p>加载中…</p>}
              {info && tab === 'members' && (info.rows as Member[]).map(member)}
              {info &&
                tab === 'invites' &&
                manage &&
                (info.rows as Invite[]).map((i) => (
                  <div className="member-row" key={i.id}>
                    <div className="team-name">
                      <strong>
                        {roles[i.role]} · {i.issuer || '历史邀请'} 发起{i.direct ? ' → ' + i.direct : ''}
                      </strong>
                      <small>
                        {i.id.slice(0, 8)} ·{' '}
                        {i.status === 'used' ? i.recipient + ' 已加入' : time(i.expires) + ' 到期'}
                      </small>
                    </div>
                    <span className="role-chip">
                      {
                        {
                          declined: '已拒绝',
                          used: '已使用',
                          expired: '已过期',
                          revoked: '已撤销',
                          pending: '待使用',
                        }[i.status]
                      }
                    </span>
                    {i.status === 'pending' && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (confirm('撤销此邀请链接？')) run('revoke', { id: i.id }, '邀请已撤销')
                        }}
                      >
                        撤销
                      </button>
                    )}
                    {!i.direct && ['pending', 'expired'].includes(i.status) && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (confirm('原链接将失效，确定重新生成？'))
                            run('renew', { id: i.id }, '请复制新链接')
                        }}
                      >
                        重新生成
                      </button>
                    )}
                  </div>
                ))}
              {info &&
                tab === 'logs' &&
                manage &&
                (info.rows as Log[]).map((l) => (
                  <div className="member-row" key={l.id}>
                    <div className="team-name">
                      <strong>
                        {l.name} · {l.kind}
                      </strong>
                      <small>{l.detail}</small>
                    </div>
                    <small>{time(l.created)}</small>
                  </div>
                ))}
              {tab === 'shares' && manage && <ShareManager key={rev} space={space} refresh={refresh} />}
              {info && ['members', 'logs', 'invites'].includes(tab) && (
                <>
                  {!info.rows.length && <div className="empty">暂无记录</div>}
                  {(!!page || info.more) && (
                    <div className="team-tools">
                      <button disabled={!page} onClick={() => setPage(page - 1)}>
                        上一页
                      </button>
                      第 {page + 1} 页
                      <button disabled={!info.more} onClick={() => setPage(page + 1)}>
                        下一页
                      </button>
                    </div>
                  )}
                </>
              )}
              {info && tab === 'settings' && (
                <div className="stack team-detail">
                  <strong>
                    <ShieldCheck size={17} /> 我的权限 · {roles[space.role]}
                  </strong>
                  <p>{space.archived ? '只读访问' : capabilities[space.role]}</p>
                  {editable ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        const v = Object.fromEntries(new FormData(e.currentTarget))
                        run('renameTeam', { ...v, icon: Number(v.icon) }, '团队资料已更新')
                      }}
                    >
                      <label>
                        团队名称
                        <input name="name" required maxLength={100} defaultValue={info.name} />
                      </label>
                      <label>
                        团队简介
                        <input
                          name="description"
                          maxLength={240}
                          defaultValue={info.description}
                          placeholder="介绍团队职责或协作方式"
                        />
                      </label>
                      <label>
                        团队图标
                        <select name="icon" defaultValue={info.icon}>
                          <option value="1">图层</option>
                          <option value="2">钢笔</option>
                          <option value="3">扩音器</option>
                        </select>
                      </label>
                      <button className="primary" disabled={busy}>
                        保存团队资料
                      </button>
                    </form>
                  ) : (
                    <p>{info.description}</p>
                  )}
                  {owner && <ArchiveControl space={space} refresh={refresh} />}
                  {!space.archived &&
                    (owner ? (
                      <p>在「成员管理」中选择成员并点击「管理」，可发起所有权转让。</p>
                    ) : (
                      <button
                        disabled={busy}
                        className="danger"
                        onClick={() => {
                          if (confirm('退出后将失去团队和已领取的分享权限，团队文件会保留。确定退出？'))
                            run('leave')
                        }}
                      >
                        退出团队
                      </button>
                    ))}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  )
}

export function JoinTeam({
  token,
  me,
  close,
  joined,
  inviteOnly,
}: {
  token: string
  me: State['me']
  close: () => void
  joined: (id: string) => void
  inviteOnly: boolean
}) {
  const [invite, setInvite] = useState<{ name: string; issuer: string; role: Role; expires: number }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    act({ op: 'previewInvite', token })
      .then(setInvite)
      .catch((e) => setError(e.message))
  }, [token])
  if (!me.account && invite)
    return (
      <Auth
        initial="bind"
        inviteOnly={inviteOnly}
        display={me.name}
        done={() => location.reload()}
        cancel={close}
      />
    )
  return (
    <Modal title="加入团队" close={close}>
      <div className="stack">
        {error && <p className="danger">{error}</p>}
        {invite && (
          <>
            <h2>{invite.name}</h2>
            <p>
              {invite.issuer || '团队负责人'} 邀请你以「{roles[invite.role]}」身份加入
            </p>
            <small>邀请有效期至 {time(invite.expires)}</small>
            <strong>
              当前账号 · {me.name}（{me.account}）
            </strong>
            <button
              disabled={busy}
              className="primary"
              onClick={async () => {
                setBusy(true)
                try {
                  joined(await act({ op: 'join', token }))
                } catch (e) {
                  setError((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              确认加入
            </button>
            <button
              disabled={busy}
              onClick={async () => {
                try {
                  await post('/api/auth', { op: 'logout' })
                  sessionChanged()
                  location.reload()
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              切换账号
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
