import { Duration, period, PermissionAudit } from './PermissionAudit'
import { useEffect, useState } from 'react'
import { FileLock2, FolderLock, RefreshCw } from 'lucide-react'
import { act } from './core'

const levels = { viewer: '只读', editor: '可编辑' }
const states = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已拒绝',
  cancelled: '已撤回',
  invalid: '已失效',
}
type Level = keyof typeof levels
type Target = { folder: boolean; level: Level; hours: number }
type Info = {
  space: string
  team: string
  choices: (Target & { target: string; ancestor: boolean })[]
  pending?: Target & { id: string }
}
type Item = Target & {
  id: string
  source: string
  title?: string
  prior?: string
  replacing: boolean
  expires?: number
  ending?: string
  ended?: number
  original?: string
  ancestor: boolean
  reason: string
  note: string
  applicant: string
  account: string
  reviewer?: string
  status: keyof typeof states
  created: number
  changed: number
  seen: boolean
}
const folderWarning = '授权范围包含此文件夹及其下的其他内容。下级独立限制仍然生效。'
const failure = (e: unknown) => (e as Error).message
export function RequestForm({ id }: { id: string }) {
  const [info, set] = useState<Info>(),
    [level, choose] = useState<Level>('viewer'),
    [hours, setHours] = useState(0),
    [reason, write] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  useEffect(() => {
    let live = true
    act({ op: 'requestInfo', id })
      .then((data: Info) => {
        if (live) {
          set(data)
          choose(data.choices[0]?.level || 'viewer')
        }
      })
      .catch((e) => {
        if (live) fail(failure(e))
      })
    return () => {
      live = false
    }
  }, [id])
  if (!info) return <p role="status">{error || '正在检查申请范围…'}</p>
  const choice = info.choices.find((c) => c.level === level),
    pending = info.pending
  async function submit() {
    wait(true)
    fail('')
    try {
      if (pending) await act({ op: 'cancelRequest', space: info!.space, id: pending.id })
      else await act({ op: 'requestAccess', id, target: choice!.target, level, reason, hours })
      set(await act({ op: 'requestInfo', id }))
      write('')
    } catch (e) {
      fail(failure(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack request-form">
      <strong>{info.team} · 团队内申请</strong>
      {pending ? (
        <>
          <p role="status">
            {pending.folder ? '文件夹' : '文件'}
            {levels[pending.level]}权限已提交（{period(pending.hours)}），等待审批。
          </p>
          <button className="small-button" disabled={busy} onClick={submit}>
            撤回申请
          </button>
        </>
      ) : choice ? (
        <>
          <select aria-label="申请权限" value={level} onChange={(e) => choose(e.target.value as Level)}>
            {info.choices.map((c) => (
              <option key={c.level} value={c.level}>
                {levels[c.level]} · {c.ancestor ? '上级文件夹' : c.folder ? '当前文件夹' : '仅当前文件'}
              </option>
            ))}
          </select>
          <label>
            申请时长
            <Duration label="申请时长" value={hours} change={setHours} />
          </label>
          {choice.folder ? (
            <p className="team-banner">
              {choice.ancestor && '需要先申请上级文件夹权限。'}
              {folderWarning}
            </p>
          ) : (
            <p>仅申请当前文件，其他文件的权限保持不变。</p>
          )}
          <textarea
            aria-label="申请理由"
            placeholder="请说明使用场景，方便管理员审批（选填）"
            value={reason}
            maxLength={500}
            rows={3}
            onChange={(e) => write(e.target.value)}
          />
          <button className="primary" disabled={busy} onClick={submit}>
            提交申请
          </button>
        </>
      ) : (
        <p>当前已达到团队角色允许的最高权限，请刷新页面或联系管理员。</p>
      )}
      {error && (
        <p className="danger" role="alert">
          {error}
        </p>
      )}
      <a href={'/?requests=' + encodeURIComponent(info.space) + '&mine=1'}>查看我的申请</a>
    </div>
  )
}
export function RequestGate({ id }: { id: string }) {
  return (
    <main className="request-gate">
      <section className="dialog stack">
        <FileLock2 size={26} />
        <h2>需要访问权限</h2>
        <RequestForm id={id} />
        <div className="footer">
          <a href="/">返回工作台</a>
          <button onClick={() => location.reload()}>重新打开</button>
        </div>
      </section>
    </main>
  )
}

export function RequestCenter({
  initialAudit,
  initialMine,
  space,
  manage,
  refresh,
}: {
  space: string
  initialAudit: boolean
  initialMine: boolean
  manage: boolean
  refresh: () => Promise<unknown>
}) {
  const [tab, change] = useState(
    manage && initialAudit ? 'audit' : manage && !initialMine ? 'pending' : 'mine',
  )
  const [page, turn] = useState(0),
    [data, set] = useState<{ rows: Item[]; more: boolean }>(),
    [rev, reload] = useState(0),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const [editing, edit] = useState(''),
    [note, write] = useState(''),
    [success, show] = useState('')
  const [hours, setHours] = useState(-1),
    [ids, select] = useState<string[]>([])
  const mine = tab === 'mine',
    audit = tab === 'audit'
  const picked = data?.rows.filter((r) => ids.includes(r.id)) || []
  const maxHours = picked.reduce((n, r) => (r.hours ? Math.min(n || r.hours, r.hours) : n), 0)
  useEffect(() => {
    let live = true
    set(undefined)
    fail('')
    edit('')
    write('')
    setHours(-1)
    select([])
    if (audit) return
    act({ op: 'accessRequests', space, tab, page })
      .then(async (result) => {
        if (!live) return
        if (page && !result.rows.length) return turn(page - 1)
        set(result)
        if (mine) {
          const ids = result.rows.filter((r: Item) => !r.seen).map((r: Item) => r.id)
          if (ids.length) await act({ op: 'readRequests', space, ids })
        }
      })
      .catch((e) => {
        if (live) fail(failure(e))
      })
    return () => {
      live = false
    }
  }, [space, tab, page, rev])
  async function decide(r: Item | null, approve?: boolean) {
    const rows = r ? [r] : picked
    if (!rows.length) return
    const summary = rows
      .map(
        (x) =>
          x.applicant +
          '（' +
          x.account +
          '） · ' +
          x.title +
          ' · ' +
          levels[x.level] +
          ' · ' +
          period(hours === -1 ? x.hours : hours) +
          (x.folder ? '（包含文件夹下其他内容）' : '') +
          (x.prior === 'deny' ? '（解除个人禁用）' : '') +
          (x.replacing ? '（替换已有临时权限）' : ''),
      )
      .join('\n')
    if (
      approve &&
      !confirm(
        '确定批准以下申请？\n' +
          summary +
          '\n临时权限从批准时起生效，到期恢复原规则。长期批准将写入个人权限。',
      )
    )
      return
    if (
      !r &&
      !approve &&
      !confirm(
        '确定拒绝这 ' +
          rows.length +
          ' 条申请？\n' +
          rows.map((x) => x.applicant + ' · ' + x.title).join('\n'),
      )
    )
      return
    wait(true)
    fail('')
    show('')
    try {
      await act({
        op: !r ? 'batchReview' : mine ? 'cancelRequest' : 'reviewRequest',
        space,
        id: r?.id,
        ids: r ? undefined : ids,
        approve,
        note,
        hours: approve && hours !== -1 ? hours : undefined,
      })
      show(
        !r
          ? '已批量' + (approve ? '批准' : '拒绝') + ' ' + rows.length + ' 条申请'
          : mine
            ? '已撤回申请'
            : approve
              ? '已批准申请'
              : '已拒绝申请',
      )
      reload((n) => n + 1)
      await refresh()
    } catch (e) {
      fail(failure(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack request-center">
      <div className="request-actions">
        {!manage && <strong>申请记录</strong>}
        {manage &&
          ['pending', 'reviewed', 'mine', 'audit'].map((k) => (
            <button
              key={k}
              className="small-button"
              aria-pressed={tab === k}
              onClick={() => {
                change(k)
                turn(0)
                show('')
              }}
            >
              {{ pending: '待审批', reviewed: '处理记录', mine: '我的申请', audit: '权限审计' }[k]}
            </button>
          ))}
        {!audit && (
          <button className="icon" title="刷新申请" onClick={() => reload((n) => n + 1)}>
            <RefreshCw size={16} />
          </button>
        )}
      </div>
      {audit ? (
        <PermissionAudit space={space} refresh={refresh} />
      ) : (
        <>
          {tab === 'pending' && !!data?.rows.length && (
            <div className="batch-review stack">
              <div className="request-actions">
                <label>
                  <input
                    type="checkbox"
                    checked={ids.length === data.rows.length}
                    disabled={busy}
                    onChange={(e) => {
                      select(e.target.checked ? data.rows.map((r) => r.id) : [])
                      edit('')
                      write('')
                      setHours(-1)
                    }}
                  />{' '}
                  全选本页
                </label>
                <span>已选 {ids.length} 项</span>
                {!!ids.length && (
                  <button
                    onClick={() => {
                      select([])
                      write('')
                      setHours(-1)
                    }}
                  >
                    取消选择
                  </button>
                )}
              </div>
              {!!ids.length && (
                <>
                  <Duration
                    label="批量批准时长"
                    value={hours}
                    change={setHours}
                    keep="按各自申请时长批准"
                    limit={maxHours}
                  />
                  <textarea
                    rows={2}
                    maxLength={500}
                    aria-label="批量审批意见"
                    placeholder="统一审批意见（选填）"
                    value={note}
                    onChange={(e) => write(e.target.value)}
                  />
                  <div className="request-actions">
                    <button className="primary" disabled={busy} onClick={() => decide(null, true)}>
                      批量批准
                    </button>
                    <button
                      className="small-button danger"
                      disabled={busy}
                      onClick={() => decide(null, false)}
                    >
                      批量拒绝
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          {error && (
            <p className="danger" role="alert">
              {error}
            </p>
          )}
          {success && (
            <p className="feedback" role="status">
              {success}
            </p>
          )}
          {data
            ? !data.rows.length && <p>暂无{tab === 'pending' ? '待审批的权限申请' : '申请记录'}</p>
            : !error && <p>正在加载申请…</p>}
          {data?.rows.map((r) => (
            <article key={r.id}>
              <div className="request-title">
                {tab === 'pending' && (
                  <input
                    type="checkbox"
                    aria-label={'选择 ' + r.applicant + ' ' + r.title}
                    disabled={busy}
                    checked={ids.includes(r.id)}
                    onChange={(e) => {
                      select(e.target.checked ? [...ids, r.id] : ids.filter((id) => id !== r.id))
                      edit('')
                      write('')
                      setHours(-1)
                    }}
                  />
                )}
                {r.folder ? <FolderLock size={18} /> : <FileLock2 size={18} />}
                <b>{r.title || '受限内容 · ' + r.source.slice(0, 8)}</b>
                <span data-status={r.status}>{states[r.status]}</span>
              </div>
              {!mine && (
                <p>
                  {r.applicant}（{r.account}）{r.ancestor && ' · 原链接指向 ' + r.original}
                </p>
              )}
              <div>
                {r.ancestor ? '上级文件夹' : r.folder ? '当前文件夹' : '仅当前文件'} · {levels[r.level]} ·
                申请 {period(r.hours)} <small>{new Date(r.created).toLocaleString()}</small>
              </div>
              {r.expires && (
                <p>
                  {r.ending || (r.expires <= Date.now() ? '权限到期' : '临时授权')} ·{' '}
                  {new Date(r.ended || r.expires).toLocaleString()}
                  {!r.ending && r.expires > Date.now() ? ' 到期' : ''}
                </p>
              )}
              {r.replacing && r.status === 'pending' && <p>批准将替换现有临时权限。</p>}
              {r.prior === 'deny' && r.status === 'pending' && (
                <p className="danger">此成员已被单独禁止访问，批准后会解除这条限制。</p>
              )}
              {r.reason && <p>申请理由　{r.reason}</p>}
              {r.folder && r.status === 'pending' && <p className="team-banner">{folderWarning}</p>}
              {r.status !== 'pending' && (
                <p>
                  {r.reviewer} {new Date(r.changed).toLocaleString()} {r.note}
                </p>
              )}
              {editing === r.id ? (
                <>
                  <label>
                    批准时长
                    <Duration
                      label="批准时长"
                      value={hours}
                      change={setHours}
                      limit={r.hours}
                      keep={'按申请时长 · ' + period(r.hours)}
                    />
                  </label>
                  <textarea
                    aria-label="审批意见"
                    placeholder="审批意见（选填）"
                    rows={2}
                    maxLength={500}
                    value={note}
                    onChange={(e) => write(e.target.value)}
                  />
                  <div className="request-actions">
                    <button className="primary" disabled={busy} onClick={() => decide(r, true)}>
                      批准
                    </button>
                    <button className="small-button danger" disabled={busy} onClick={() => decide(r, false)}>
                      拒绝
                    </button>
                    <button disabled={busy} onClick={() => edit('')}>
                      取消
                    </button>
                  </div>
                </>
              ) : (
                <div className="request-actions">
                  {r.status === 'pending' && !ids.length && (
                    <button
                      className="small-button"
                      disabled={busy}
                      onClick={() => (mine ? decide(r) : (edit(r.id), write(''), setHours(-1)))}
                    >
                      {mine ? '撤回申请' : '审批'}
                    </button>
                  )}
                  {(mine || r.status === 'pending') && (
                    <a
                      target="_blank"
                      rel="noopener"
                      href={import.meta.env.BASE_URL + '?file=' + encodeURIComponent(r.source)}
                    >
                      打开原链接
                    </a>
                  )}
                </div>
              )}
            </article>
          ))}
          {(!!page || data?.more) && (
            <div className="request-actions">
              <button disabled={!page} onClick={() => turn(page - 1)}>
                上一页
              </button>
              第 {page + 1} 页
              <button disabled={!data?.more} onClick={() => turn(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
