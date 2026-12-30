import { useEffect, useState } from 'react'
import { RefreshCw, Clock3, History } from 'lucide-react'
import { act } from './core'

export const period = (hours: number) =>
  ({ 0: '长期', 1: '1 小时', 24: '1 天', 168: '7 天', 720: '30 天' })[hours]
export function Duration({
  label,
  value,
  change,
  limit = 0,
  keep,
}: {
  label: string
  value: number
  change: (h: number) => void
  limit?: number
  keep?: string
}) {
  return (
    <select
      className="grant-duration"
      aria-label={label}
      value={value}
      onChange={(e) => change(Number(e.target.value))}
    >
      {keep && <option value={-1}>{keep}</option>}
      {[0, 1, 24, 168, 720]
        .filter((h) => !limit || (h > 0 && h <= limit))
        .map((h) => (
          <option key={h} value={h}>
            {period(h)}
          </option>
        ))}
    </select>
  )
}

type AuditRow = {
  id: string
  actor: string
  account?: string
  created: number
  kind: string
  detail: string
  location: string
  label: string
  level: string
  descendants: boolean
  expires: number
  ended?: number
  ending?: string
  closer?: string
  request_id?: string
}
const scope: Record<string, string> = { person: '成员', dept: '部门', group: '成员组' }
const tabs: Record<string, string> = {
  events: '变更记录',
  active: '临时授权',
  soon: '24 小时内到期',
  ended: '已回收',
}
const date = (time: number) => new Date(time).toLocaleString()
export function PermissionAudit({ space, refresh }: { space: string; refresh: () => Promise<unknown> }) {
  const [tab, switchTo] = useState('events'),
    [group, filter] = useState('all'),
    [days, limit] = useState(0),
    [q, search] = useState(''),
    [page, turn] = useState(0),
    [rev, reload] = useState(0)
  const [data, set] = useState<{ rows: AuditRow[]; more: boolean; archived: boolean }>(),
    [error, warn] = useState(''),
    [busy, wait] = useState(false),
    [feedback, show] = useState('')
  const events = tab === 'events'
  useEffect(() => {
    let live = true
    set(undefined)
    warn('')
    const timer = setTimeout(
      () => {
        act({ op: 'permissionAudit', space, tab, page, group, q, days })
          .then((result) => {
            if (!live) return
            if (!result.rows.length && page) turn(page - 1)
            else set(result)
          })
          .catch((e) => {
            if (live) warn(e.message)
          })
      },
      q ? 180 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [tab, space, page, group, q, days, rev])
  async function revoke(row: AuditRow) {
    if (
      !confirm(
        '立即撤销「' +
          row.label +
          '」对「' +
          row.location +
          '」的临时权限？\n撤销后按当前长期规则重新计算权限。',
      )
    )
      return
    wait(true)
    warn('')
    try {
      await act({ op: 'revokeTemporary', space, id: row.id })
      show('临时权限已撤销')
      reload((n) => n + 1)
      await refresh()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack permission-audit">
      <div className="request-actions">
        {Object.entries(tabs).map(([key, label]) => (
          <button
            className="small-button"
            aria-pressed={key === tab}
            key={key}
            onClick={() => {
              switchTo(key)
              turn(0)
              show('')
              search('')
            }}
          >
            {label}
          </button>
        ))}
        <button className="icon" title="刷新审计" onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="audit-search">
        <input
          type="search"
          aria-label="搜索审计记录"
          placeholder={events ? '搜索操作人、成员、路径或批次' : '搜索授权人、授权对象或路径'}
          value={q}
          onChange={(e) => {
            search(e.target.value)
            turn(0)
          }}
        />
        {events && (
          <>
            <select
              aria-label="审计类型"
              value={group}
              onChange={(e) => {
                filter(e.target.value)
                turn(0)
              }}
            >
              <option value="all">全部变更</option>
              <option value="grant">授权与回收</option>
              <option value="review">申请与审批</option>
              <option value="team">成员与组织</option>
              <option value="share">对外分享</option>
            </select>
            <select
              aria-label="审计时间"
              value={days}
              onChange={(e) => {
                limit(Number(e.target.value))
                turn(0)
              }}
            >
              <option value={0}>全部时间</option>
              {[1, 7, 30, 90].map((d) => (
                <option key={d} value={d}>
                  近 {d} 天
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      {feedback && (
        <p role="status" className="feedback">
          {feedback}
        </p>
      )}
      {!data && !error && <p>正在查询…</p>}
      {data && !data.rows.length && <p>暂无符合条件的记录</p>}
      {data?.rows.map((r) =>
        events ? (
          <article key={r.id}>
            <div className="request-title">
              <History size={16} />
              <b>{r.kind}</b>
              <small>{date(r.created)}</small>
            </div>
            <div>
              {r.actor}
              {r.account && '（' + r.account + '）'}
            </div>
            <p>{r.detail}</p>
          </article>
        ) : (
          <article key={r.id}>
            <div className="request-title">
              <Clock3 size={16} />
              <b>{r.location}</b>
              <span>{r.level === 'editor' ? '可编辑' : '只读'}</span>
            </div>
            <div>
              {scope[r.kind]} · {r.label}
              {r.descendants && '（含下级）'}
            </div>
            <p>
              {r.actor} 授权于 {date(r.created)} · {date(r.expires)} 到期
              {r.request_id && ' · 申请 ' + r.request_id.slice(0, 8)}
            </p>
            {tab === 'ended' || r.expires <= Date.now() ? (
              <p>
                {r.closer || '系统'} · {r.ending || '权限到期'} · {date(r.ended || r.expires)}
              </p>
            ) : (
              !data.archived && (
                <div className="request-actions">
                  <button disabled={busy} className="small-button danger" onClick={() => revoke(r)}>
                    提前撤销
                  </button>
                </div>
              )
            )}
          </article>
        ),
      )}
      {(page > 0 || data?.more) && (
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
    </div>
  )
}
