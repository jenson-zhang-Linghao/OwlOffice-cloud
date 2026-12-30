import type { State, Doc } from '../core'

type Level = 'viewer' | 'editor' | 'deny'
type Rule = {
  id: string
  target: string
  subject: string
  label: string
  level: Level
  descendants?: boolean
  created: number
  expires: number
  ending?: string
  ended?: number
}
type Entry = { id: string; level: Level; descendants?: boolean; keep?: string; hours?: number }
type RequestRow = {
  id: string
  space: string
  source: string
  member: string
  applicant: string
  account: string
  title: string
  level: Level
  hours: number
  status: string
  created: number
  reason: string
  changed: number
  reviewer?: string
  note?: string
}
export type Permissions = {
  rules: Rule[]
  requests: RequestRow[]
  events: {
    id: string
    space: string
    actor: string
    kind: string
    detail: string
    created: number
    group: string
  }[]
}
type Workspace = State & Permissions
const people = [
  { id: 'lin', name: '林晓', department: 'product-dept', groups: ['review'] },
  { id: 'chen', name: '陈晨', department: 'design-dept', groups: ['review'] },
]
const units = [
  { id: 'product-dept', name: '产品部', kind: 'dept' },
  { id: 'design-dept', name: '设计部', kind: 'dept' },
  { id: 'review', name: '评审组', kind: 'group' },
]
const labels = { viewer: '只读', editor: '可编辑', deny: '禁止访问' }
function event(
  data: Workspace,
  space: string,
  kind: string,
  detail: string,
  group = 'grant',
  actor = data.me.name,
) {
  data.events.unshift({ id: crypto.randomUUID(), space, kind, detail, created: Date.now(), group, actor })
}
function add(data: Workspace, d: Doc, e: Entry) {
  const label = [...people, ...units].find((x) => x.id === e.id)!.name
  const now = Date.now()
  const row = {
    id: crypto.randomUUID(),
    target: d.id,
    subject: e.id,
    label,
    created: now,
    expires: e.hours ? now + e.hours * 3600000 : 0,
    level: e.level,
    descendants: e.descendants,
  }
  data.rules.push(row)
  event(
    data,
    d.space,
    e.hours ? '临时授权' : '设置权限',
    label + ' · ' + d.name + ' · ' + labels[e.level] + (e.hours ? ' · ' + e.hours + ' 小时' : ''),
  )
  return row
}
export function seedPermissions(data: Workspace) {
  for (const [i, d] of data.docs.slice(0, 2).entries()) {
    d.limited = true
    add(data, d, { id: 'lin', level: 'viewer' })
    add(data, d, { id: 'chen', level: 'viewer' })
    const member = people[i]
    const hours = i ? 24 : 1
    const created = Date.now() - (i + 1) * 360000
    data.requests.push({
      id: crypto.randomUUID(),
      member: member.id,
      applicant: member.name,
      account: member.id,
      space: d.space,
      source: d.id,
      title: d.name,
      level: 'editor',
      hours,
      created,
      changed: created,
      status: 'pending',
      reason: i ? '需要更新本周项目进度' : '需要补充评审意见',
    })
    event(data, d.space, '申请权限', member.name + ' · ' + d.name + ' · 可编辑', 'review', member.name)
  }
}
export function invalidateRequests(data: Workspace, docs: Doc[]) {
  const ids = new Set(docs.map((d) => d.id))
  for (const r of data.requests) {
    if (r.status !== 'pending' || !ids.has(r.source)) continue
    r.status = 'invalid'
    r.changed = Date.now()
    r.note = '文件路径或权限范围已变化'
    event(data, r.space, '申请失效', r.applicant + ' · ' + r.title, 'review', '系统')
  }
}
type Action = {
  op: string
  id: string
  space: string
  tab?: string
  ids?: string[]
  page?: number
  group?: string
  days?: number
  q?: string
  approve?: boolean
  note?: string
  hours?: number
  entries?: Entry[]
  units?: Entry[]
  limited?: boolean
  scope?: string
}
export function permissions(data: Workspace, a: Action) {
  const { op, id, space, tab } = a
  const now = Date.now()
  const docs = data.docs.filter((d) => d.space === space && !d.deleted)
  const active = (rule: Rule) => !rule.ending && (!rule.expires || rule.expires > now)
  for (const r of data.rules.filter((r) => !r.ending && r.expires && r.expires <= now)) {
    r.ending = '权限到期'
    r.ended = r.expires
    const d = data.docs.find((d) => d.id === r.target)
    if (d) event(data, d.space, r.ending, r.label + ' · ' + d.name, 'grant', '系统')
  }
  const page = (rows: unknown[]) => {
    const start = (a.page || 0) * 20
    return { rows: rows.slice(start, start + 20), more: rows.length > start + 20 }
  }
  if (op === 'accessRequests') {
    const rows =
      tab === 'mine'
        ? []
        : data.requests.filter((r) => r.space === space && (tab === 'pending') === (r.status === 'pending'))
    return page(rows)
  }
  if (op === 'reviewRequest' || op === 'batchReview') {
    for (const key of a.ids || [id]) {
      const r = data.requests.find((r) => r.id === key && r.space === space)
      const d = docs.find((d) => d.id === r?.source)
      if (!r || r.status !== 'pending' || !d || !d.limited) throw Error('申请已变化，请刷新')
      r.status = a.approve ? 'approved' : 'rejected'
      r.changed = now
      r.note = a.note
      r.reviewer = data.me.name
      if (a.approve) {
        const hours = a.hours ?? r.hours
        if (hours <= 0 || hours > r.hours) throw Error('不能超过申请期限')
        add(data, d, { id: r.member, level: r.level, hours })
      }
      event(
        data,
        space,
        a.approve ? '批准申请' : '拒绝申请',
        r.applicant + ' · ' + d.name + ' · ' + (a.note || ''),
        'review',
      )
    }
    return
  }
  const match = (...fields: string[]) =>
    fields
      .join(' ')
      .toLowerCase()
      .includes((a.q || '').toLowerCase())
  if (op === 'permissionAudit') {
    if (tab === 'events')
      return page(
        data.events.filter(
          (e) =>
            e.space === space &&
            (!a.group || a.group === 'all' || e.group === a.group) &&
            (!a.days || now - e.created <= a.days * 86400000) &&
            match(e.kind, e.detail, e.actor),
        ),
      )
    return page(
      data.rules.flatMap((r) => {
        const d = docs.find((d) => d.id === r.target)
        if (
          !r.expires ||
          !d ||
          (tab === 'ended' ? active(r) : !active(r)) ||
          (tab === 'soon' && r.expires - now > 86400000) ||
          !match(r.label, d.name, data.me.name)
        )
          return []
        return [
          {
            ...r,
            kind: units.find((u) => u.id === r.subject)?.kind || 'person',
            location: d.name,
            actor: data.me.name,
            closer: r.ending === '权限到期' ? '系统' : data.me.name,
          },
        ]
      }),
    )
  }
  if (op === 'revokeTemporary') {
    const r = data.rules.find((r) => r.id === id && r.expires && active(r))
    const d = docs.find((d) => d.id === r?.target)
    if (!r || !d) throw Error('授权已失效')
    r.ending = '撤销临时权限'
    r.ended = now
    event(data, space, r.ending, r.label + ' · ' + d.name)
    return
  }
  const d = docs.find((d) => d.id === id)
  if (!d) throw Error('文件不存在')
  const path = [d]
  let parent = docs.find((f) => f.id === d.parent)
  while (parent) {
    path.unshift(parent)
    const key = parent.parent
    parent = docs.find((f) => f.id === key)
  }
  const rules = path.filter((p) => p.limited)
  const current = data.rules.filter((r) => active(r) && r.target === id)
  const scope = JSON.stringify([d.parent, d.limited, current])
  function settings(subject: string) {
    const rows = current.filter((r) => r.subject === subject)
    const standing = rows.find((r) => !r.expires)
    return {
      level: standing?.level || null,
      descendants: !!standing?.descendants,
      temporary: rows.find((r) => r.expires),
    }
  }
  if (op === 'setFolder' || op === 'setFile') {
    if (a.scope !== scope) throw Error('权限已变化，请重新打开')
    const entries = a.limited ? [...(a.entries || []), ...(a.units || [])] : []
    for (const row of current) {
      const e = entries.find((x) => x.id === row.subject)
      if (
        row.expires
          ? e?.keep === row.id
          : e?.hours || e?.keep || (e?.level === row.level && !!e?.descendants === !!row.descendants)
      )
        continue
      row.ending = '替换临时权限'
      row.ended = now
    }
    for (const e of entries) {
      if (
        e.keep ||
        (!e.hours && data.rules.some((r) => active(r) && !r.expires && r.target === id && r.subject === e.id))
      )
        continue
      add(data, d, e)
    }
    d.limited = !!a.limited
    invalidateRequests(data, [d])
    event(data, space, '权限变更', d.name + (d.limited ? ' · 限制访问' : ' · 恢复继承'))
    return
  }
  const members = people.map((p) => {
    let role: string | null = 'editor',
      inherited: string | null = 'editor'
    const sources = rules.map((f) => {
      const grant = (subject: string) => {
        const rows = data.rules.filter((r) => active(r) && r.subject === subject && r.target === f.id)
        return rows.find((r) => r.expires) || rows[0]
      }
      const org = [p.department, ...p.groups].map(grant)
      const row = grant(p.id) || org.find((r) => r?.level === 'editor') || org.find(Boolean)
      if (!row || row.level === 'deny') role = null
      else if (role && row.level === 'viewer') role = 'viewer'
      if (f.id !== id) inherited = role
      return (
        f.name +
        ' · ' +
        (row ? row.label + ' ' + labels[row.level] + (row.expires ? '（临时）' : '') : '未授权')
      )
    })
    return { ...p, ...settings(p.id), base: 'editor', role, inherited, sources }
  })
  return {
    people: [{ ...data.me, base: 'owner', role: 'owner', inherited: 'owner', groups: [] }, ...members],
    units: units.map((u) => ({ ...u, ...settings(u.id) })),
    rules,
    limited: d.limited,
    links: [],
    scope,
    version: d.version,
    manage: true,
    live: false,
  }
}
