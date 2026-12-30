import { Duration } from './PermissionAudit'
import { useEffect, useState } from 'react'
import { ShieldCheck, Link2, LockKeyhole, UsersRound } from 'lucide-react'
import { act, roles, type Doc, type Policy, type Role, type Space } from './core'
import { FileIcon } from './ui'

type Entry = {
  id: string
  name: string
  temporary?: { id: string; level: Level; expires: number; descendants: boolean }
}
type Level = 'viewer' | 'editor'
type Unit = Entry & {
  parent: string | null
  kind: 'dept' | 'group'
  level: Level | null
  descendants: boolean
}
type Person = Entry & {
  reason?: string | null
  base: Role | null
  role: Role | null
  received: boolean
  inherited: Role | null
  department: string | null
  groups: string[]
  sources?: string[]
  level: Level | 'deny' | null
}
type FolderInfo = {
  units: Unit[]
  scope: string
  people: Person[]
  rules: Entry[]
  limited: boolean
  links: Entry[]
  version: number
  live: boolean
  archived?: boolean
  manage: boolean
}
type RecordRow = Entry & {
  issuer: string | null
  handle: string
  shared_at: number | null
  share_expires: number | null
  live: boolean
  recipients: number
}
type AccessRow = Entry & {
  role: Role
  received: boolean
  sources?: string[]
  rules: string[]
  folder: boolean
  parent: string | null
}
const policies = { internal: '仅团队内', managers: '仅管理人员可对外分享', editors: '编辑者也可对外分享' }
const time = (n: number | null) => (n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '长期有效')
const describe = (r: Role | null) => (r ? roles[r] : '无权限')
const includes = (a: string, b: string) => a.toLowerCase().includes(b.trim().toLowerCase())
type Move = {
  id: string
  name: string
  changes: boolean
  cross: boolean
  items: number
  links: string[]
  changed: (Entry & { before_role: Role | null; after_role: Role | null })[]
}
export function confirmMove(preview: Move[]) {
  const rows = preview.filter((r) => r.changes || r.links.length)
  if (!rows.length) return true
  return confirm(
    '移动后，目标目录的权限将生效。文件和子目录原有的独立限制仍会保留。\n\n' +
      rows
        .map(
          (r) =>
            r.name +
            ' · ' +
            r.items +
            ' 项' +
            (r.cross ? ' · 跨空间' : '') +
            ' · 撤销 ' +
            r.links.length +
            ' 条外链\n' +
            (r.changed.length
              ? r.changed
                  .map((p) => p.name + '  ' + describe(p.before_role) + ' → ' + describe(p.after_role))
                  .join('\n')
              : '成员访问范围不变'),
        )
        .join('\n\n') +
      '\n\n确认移动？',
  )
}
export function ShareFile({
  doc,
  space,
  copy,
  run,
  close,
}: {
  doc: Doc
  space: Space
  copy: (url: string) => Promise<void>
  run: (a: object, msg?: string) => Promise<unknown>
  close: () => void
}) {
  const [days, setDays] = useState(7),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const external = location.origin + '/#share=',
    internal = location.origin + '/?file=' + doc.id
  async function share(enabled: boolean) {
    if (!enabled && !confirm('撤销后，已领取此链接的外部用户也将失去访问权限。确定撤销？')) return
    setBusy(true)
    try {
      const key = await run({ op: 'share', enabled, id: doc.id, days, handle: doc.share_id })
      if (enabled) await copy(external + key)
      else close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <div className="doc-line">
        <FileIcon doc={doc} />
        {doc.name}
      </div>
      {!space.personal && (
        <>
          <strong>
            <UsersRound size={16} /> 团队内链接
          </strong>
          <p>成员可通过内部链接访问或申请权限。复制链接不会扩大权限。</p>
          <div className="inline-copy">
            <input readOnly value={internal} onFocus={(e) => e.target.select()} />
            <button onClick={() => copy(internal)}>复制内部链接</button>
          </div>
          <hr />
        </>
      )}
      <strong>
        <Link2 size={16} /> 对外分享
      </strong>
      {!doc.publish ? (
        <p>
          {doc.restricted
            ? '该文档受访问限制，不能对外分享。'
            : '团队策略为「' + policies[space.policy] + '」，你无法创建外链。'}
        </p>
      ) : doc.share ? (
        <>
          <p>
            持有链接并登录的用户可查看和下载。
            {doc.share_expires ? '到期时间 ' + time(doc.share_expires) : '长期有效'}
          </p>
          <input readOnly value={external + doc.share} onFocus={(e) => e.target.select()} />
          <div className="footer">
            <button disabled={busy} onClick={() => share(false)}>
              撤销外链
            </button>
            <button className="primary" onClick={() => copy(external + doc.share)}>
              复制链接
            </button>
          </div>
        </>
      ) : (
        <>
          <p>获得链接的用户登录后可查看和下载，已有团队权限保持不变。</p>
          <label>
            有效期
            <select aria-label="有效期" value={days} onChange={(e) => setDays(+e.target.value)}>
              <option value={1}>1 天</option>
              <option value={7}>7 天</option>
              <option value={30}>30 天</option>
              <option value={0}>长期有效</option>
            </select>
          </label>
          <button className="primary" disabled={busy} onClick={() => share(true)}>
            创建并复制链接
          </button>
        </>
      )}
      {error && <p className="danger">{error}</p>}
    </div>
  )
}
type Individual = Level | 'deny' | ''
type Subject = 'people' | 'dept' | 'group'
function effective(p: Person, personal: Individual, byId: Map<string, Unit>) {
  if (!p.inherited) return { role: null, from: '上级禁止访问' }
  if (p.base === 'owner' || p.base === 'admin') return { role: p.base, from: '管理权限' }
  if (personal === 'deny') return { role: null, from: '个人禁止' }
  const matches: Unit[] = []
  if (!personal) {
    for (const id of p.groups) {
      const g = byId.get(id)
      if (g?.level) matches.push(g)
    }
    let dept = p.department
    while (dept) {
      const u = byId.get(dept)
      if (u?.level && (p.department === dept || u.descendants)) matches.push(u)
      dept = u?.parent || null
    }
  }
  if (!personal && !matches.length) return { role: null, from: '未授权' }
  const edit = personal === 'editor' || matches.some((u) => u.level === 'editor')
  const role = edit && p.inherited === 'editor' ? 'editor' : 'viewer'
  const source = personal ? '个人授权' : matches.map((u) => u.name).join('、')
  return { role, from: source + (edit && role === 'viewer' ? ' · 受上级或团队限制' : '') }
}
export function DocumentAccess({
  doc,
  edit,
  close,
  refresh,
}: {
  doc: Doc
  edit: boolean
  close: () => void
  refresh: () => Promise<unknown>
}) {
  const folder = doc.size === null,
    kind = folder ? '文件夹' : '文件'
  const [info, set] = useState<FolderInfo>(),
    [limited, limit] = useState(false),
    [durations, duration] = useState<Record<string, number>>({}),
    [grants, grant] = useState<Record<string, Individual>>({}),
    [units, update] = useState<Unit[]>([]),
    [subject, tab] = useState<Subject>('people'),
    [q, search] = useState(''),
    [err, fail] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    act({ op: edit ? (folder ? 'folderInfo' : 'fileInfo') : 'inspectDoc', space: doc.space, id: doc.id })
      .then((v: FolderInfo) => {
        if (!live) return
        set(v)
        limit(v.limited)
        if (edit) {
          duration(
            Object.fromEntries([...v.people, ...v.units].filter((p) => p.temporary).map((p) => [p.id, -1])),
          )
          update(
            v.units.map((u) =>
              u.temporary ? { ...u, level: u.temporary.level, descendants: u.temporary.descendants } : u,
            ),
          )
          grant(Object.fromEntries(v.people.map((p) => [p.id, p.temporary?.level || p.level || ''])))
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [doc.id, doc.space, edit])
  const byId = new Map(units.map((u) => [u.id, u]))
  const people =
    info?.people.map((p) => ({ ...p, access: edit ? effective(p, grants[p.id] || '', byId) : null })) || []
  const counts = new Map<string, number>()
  if (edit)
    for (const p of people) {
      for (const id of p.groups) counts.set(id, (counts.get(id) || 0) + 1)
      let dept = p.department
      while (dept) {
        const u = byId.get(dept)
        if (dept === p.department || u?.descendants) counts.set(dept, (counts.get(dept) || 0) + 1)
        dept = u?.parent || null
      }
    }
  const editors = people.filter((p) => p.access?.role === 'editor').length
  const readers = people.filter((p) => p.access?.role === 'viewer').length
  const blocked = people.filter((p) => p.access && !p.access.role).length
  const summary =
    '除管理人员外，' + editors + ' 人可编辑，' + readers + ' 人只读，' + blocked + ' 人不可访问。'
  const name = subject === 'dept' ? '部门' : subject === 'group' ? '成员组' : '成员'
  const matching = units.filter((u) => u.kind === subject && includes(u.name, q))
  const visible = people.filter((p) => includes(p.name, q) || includes(p.id, q))
  const originals = new Map<string, Person | Unit>(
    [...(info?.people || []), ...(info?.units || [])].map((p) => [p.id, p]),
  )
  function expiry(id: string) {
    const hours = durations[id] || 0
    return hours === -1 ? { keep: originals.get(id)?.temporary?.id } : { hours }
  }
  function changeLevel(id: string, enabled: boolean) {
    if (!enabled || durations[id] === -1) duration((prev) => ({ ...prev, [id]: enabled ? 1 : 0 }))
  }
  function timeSelect(p: Person | Unit, level: Individual | null) {
    if (!level || level === 'deny') return null
    const original = originals.get(p.id)
    const current =
      !!p.temporary &&
      level === p.temporary.level &&
      (!('descendants' in p) || p.descendants === p.temporary.descendants)
    const hours = durations[p.id] || 0
    return (
      <div className="duration-cell">
        <Duration
          label={p.name + '的授权期限'}
          value={hours}
          change={(value) => duration({ ...durations, [p.id]: value })}
          keep={current ? '保留到期日' : undefined}
        />
        {!!hours && (
          <small>
            {hours === -1 && p.temporary && new Date(p.temporary.expires).toLocaleString() + ' 到期 · '}
            到期恢复
            {original?.level === 'deny'
              ? '禁止访问'
              : original?.level === 'editor'
                ? '可编辑'
                : original?.level === 'viewer'
                  ? '只读'
                  : 'base' in p
                    ? '随组织'
                    : '未授权'}
          </small>
        )}
      </div>
    )
  }
  function patch(id: string, changes: Partial<Unit>) {
    changeLevel(id, changes.level !== null)
    update((prev) => prev.map((u) => (u.id === id ? { ...u, ...changes } : u)))
  }
  async function save() {
    if (!info) return
    const entries = Object.entries(grants)
      .filter(([, level]) => level)
      .map(([id, level]) => ({ id, level, ...expiry(id) }))
    const selected = units
      .filter((u) => u.level)
      .map(({ id, level, descendants }) => ({ id, level, descendants, ...expiry(id) }))
    const msg = limited
      ? summary +
        (Object.values(durations).some((h) => h > 0)
          ? '\n新增或更新的临时授权从保存时开始计时，到期后恢复原规则。'
          : '') +
        ([...originals.values()].some((p) => p.temporary && durations[p.id] !== -1)
          ? '\n变更将结束对应的原临时授权。'
          : '') +
        (selected.length ? '\n已授权 ' + selected.length + ' 个部门或成员组，人员变动时自动更新。' : '') +
        (info.links.length ? '\n将撤销 ' + info.links.length + ' 条外链。' : '')
      : '将恢复上级权限并清除本级所有规则，原先无权访问的成员可能获得权限。'
    if (!confirm(msg + '\n确认保存？')) return
    setBusy(true)
    try {
      await act({
        op: folder ? 'setFolder' : 'setFile',
        space: doc.space,
        id: doc.id,
        version: info.version,
        scope: info.scope,
        limited,
        entries,
        units: selected,
        revoke: info.links.map((l) => l.id),
      })
      await refresh()
      close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const parentRules = info?.rules.filter((r) => !edit || r.id !== doc.id)
  return (
    <div className="stack access-doc">
      <div className="doc-line">
        <FileIcon doc={doc} />
        <b>{doc.name}</b>
      </div>
      {err && (
        <p role="alert" className="danger">
          {err}
        </p>
      )}
      {info && (
        <>
          <p>
            {parentRules?.length
              ? '受限路径 · ' + parentRules.map((r) => r.name).join(' / ')
              : '继承团队权限'}
          </p>
          {edit ? (
            <>
              <select
                aria-label={kind + '访问范围'}
                value={limited ? 'limited' : 'inherit'}
                onChange={(e) => limit(e.target.value === 'limited')}
              >
                <option value="inherit">继承上级权限</option>
                <option value="limited">仅指定成员、部门或成员组可访问</option>
              </select>
              <p>所有者和管理员始终可管理。个人设置优先，多条组织授权取较高权限，不能超过团队和上级权限。</p>
              {limited && (
                <p>
                  选择只读或可编辑后可设置期限。临时权限到期后按原规则计算，在「权限审批 →
                  权限审计」可提前撤销。
                </p>
              )}
              {limited && !!info.links.length && (
                <div className="access-warning">
                  保存后将撤销 {info.links.length} 条外链
                  {info.links.map((l) => (
                    <div key={l.id}>{l.name}</div>
                  ))}
                </div>
              )}
              {limited && (
                <>
                  <div className="subject-tabs">
                    {(['people', 'dept', 'group'] as const).map((k) => (
                      <button
                        key={k}
                        aria-pressed={subject === k}
                        onClick={() => {
                          tab(k)
                          search('')
                        }}
                      >
                        {k === 'people' ? '成员' : k === 'dept' ? '部门' : '成员组'}
                        <small>
                          {k === 'people'
                            ? Object.values(grants).filter(Boolean).length
                            : units.filter((u) => u.kind === k && u.level).length}
                        </small>
                      </button>
                    ))}
                  </div>
                  {subject !== 'people' && (
                    <p>
                      {subject === 'dept'
                        ? '默认仅直属成员。勾选「含下级」后，授权覆盖所有下级部门。'
                        : '新成员入组后自动获得授权，离组后失去该组授权。'}
                    </p>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <strong>
                <ShieldCheck size={16} /> {info.manage ? '谁可以访问' : '我的访问权限'}
              </strong>
              <p>
                {info.live ? '外链有效。其他持有链接的人登录后也能阅读和下载。' : '没有有效的外部分享链接。'}
              </p>
            </>
          )}
          {(!edit || limited) && (
            <>
              <input placeholder={'查找' + name} value={q} onChange={(e) => search(e.target.value)} />
              <div className="access-list scroll" key={subject}>
                {subject === 'people'
                  ? visible.map((p) => (
                      <div className="member-row" key={p.id}>
                        <div className="team-name">
                          <strong>{p.name}</strong>
                          <small>
                            {p.base ? roles[p.base] : '团队外'} · {p.id.slice(0, 8)}
                          </small>
                          {edit && p.access && !['owner', 'admin'].includes(p.base!) && (
                            <small className="effective">
                              {p.access.role ? roles[p.access.role as Role] : '不可访问'} · {p.access.from}
                            </small>
                          )}
                          {!edit &&
                            p.sources?.map((s, i) => (
                              <small className="access-source" key={i}>
                                {s}
                              </small>
                            ))}
                        </div>
                        {edit ? (
                          p.base === 'admin' || p.base === 'owner' ? (
                            <small>管理权限</small>
                          ) : (
                            <>
                              <select
                                aria-label={p.name + '的' + kind + '权限'}
                                value={grants[p.id] || ''}
                                onChange={(e) => {
                                  changeLevel(p.id, ['viewer', 'editor'].includes(e.target.value))
                                  grant({ ...grants, [p.id]: e.target.value as Individual })
                                }}
                              >
                                <option value="">随组织</option>
                                <option value="deny">禁止访问</option>
                                {(p.inherited || grants[p.id] === 'viewer') && (
                                  <option value="viewer" disabled={!p.inherited}>
                                    只读
                                  </option>
                                )}
                                {(p.inherited === 'editor' || grants[p.id] === 'editor') && (
                                  <option value="editor" disabled={p.inherited !== 'editor'}>
                                    可编辑
                                  </option>
                                )}
                              </select>
                              {timeSelect(p, grants[p.id])}
                            </>
                          )
                        ) : (
                          <div className="access-explain">
                            <strong>{p.role ? describe(p.role) : p.received ? '只读' : '不可访问'}</strong>
                            <small>
                              {info.archived && p.role
                                ? '归档只读'
                                : p.base === 'owner' || p.base === 'admin'
                                  ? '管理权限'
                                  : !p.base
                                    ? '外部分享'
                                    : p.reason
                                      ? '受限于「' + p.reason + '」'
                                      : info.rules.length
                                        ? '独立授权'
                                        : '团队角色'}
                              {p.base && p.received ? ' · 已领取分享' : ''}
                            </small>
                          </div>
                        )}
                      </div>
                    ))
                  : matching.map((u) => (
                      <div className="member-row" key={u.id}>
                        <div className="team-name">
                          <strong>{u.name}</strong>
                          <small>{counts.get(u.id) || 0} 位成员</small>
                        </div>
                        {u.kind === 'dept' && (
                          <label className="include-sub">
                            <input
                              type="checkbox"
                              aria-label={u.name + '含下级'}
                              checked={u.descendants}
                              onChange={(e) => patch(u.id, { descendants: e.target.checked })}
                            />
                            含下级
                          </label>
                        )}
                        <select
                          aria-label={u.name + '的' + name + '权限'}
                          value={u.level || ''}
                          onChange={(e) => patch(u.id, { level: (e.target.value || null) as Level | null })}
                        >
                          <option value="">未授权</option>
                          <option value="viewer">只读</option>
                          <option value="editor">可编辑</option>
                        </select>
                        {timeSelect(u, u.level)}
                      </div>
                    ))}
                {!(subject === 'people' ? visible : matching).length && (
                  <p className="access-empty">
                    {q || subject === 'people'
                      ? '没有匹配的' + name
                      : '暂无' + name + '，请在「团队管理 → 组织管理」中新建。'}
                  </p>
                )}
              </div>
            </>
          )}
          {edit && limited && <p className="access-summary">{summary}</p>}
          {edit && (
            <div className="footer">
              <button onClick={close}>取消</button>
              <button className="primary" disabled={busy} onClick={save}>
                保存权限
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
export function MemberAccess({ space, id }: { space: string; id: string }) {
  const [list, set] = useState<AccessRow[]>(),
    [q, search] = useState(''),
    [error, fail] = useState('')
  useEffect(() => {
    act({ op: 'inspectMember', space, id })
      .then(set)
      .catch((e) => fail(e.message))
  }, [space, id])
  if (!list) return <p>{error || '正在检查权限…'}</p>
  const index = new Map(list.map((r) => [r.id, r]))
  function path(r: AccessRow) {
    const parts = [r.name]
    let p = r.parent && index.get(r.parent)
    while (p) {
      parts.unshift(p.name)
      p = p.parent && index.get(p.parent)
    }
    return parts.join(' / ')
  }
  return (
    <details className="member-access">
      <summary>可访问的文件与目录 · {list.length}</summary>
      <input placeholder="筛选文件或目录" value={q} onChange={(e) => search(e.target.value)} />
      <div className="access-list scroll">
        {list
          .filter((r) => includes(path(r), q))
          .map((r) => (
            <div className="member-row" key={r.id}>
              <FileIcon doc={{ name: r.name, size: r.folder ? null : 0 }} />
              <div className="team-name">
                <span>{path(r)}</span>
                <small>
                  {r.rules.length ? '受限路径 · ' + r.rules.join(' / ') : '团队角色'}
                  {r.received ? ' · 已领取外链' : ''}
                  {!!r.sources?.length && <span className="access-source">{r.sources.join(' / ')}</span>}
                </small>
              </div>
              <span className="role-chip">{describe(r.role)}</span>
            </div>
          ))}
      </div>
    </details>
  )
}
export function ShareManager({ space, refresh }: { space: Space; refresh: () => Promise<unknown> }) {
  const [rows, setRows] = useState<RecordRow[]>([]),
    [chosen, select] = useState<string[]>([]),
    [policy, setPolicy] = useState(space.policy),
    [affected, preview] = useState<Entry[]>(),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [msg, note] = useState('')
  const [file, setFile] = useState(''),
    [issuer, setIssuer] = useState(''),
    [expiry, setExpiry] = useState('all')
  const owner = space.role === 'owner'
  async function load() {
    setRows(await act({ op: 'shareList', space: space.id }))
    select([])
  }
  useEffect(() => {
    load().catch((e) => fail(e.message))
  }, [space.id])
  useEffect(() => {
    setPolicy(space.policy)
    preview(undefined)
  }, [space.policy])
  async function run(op: string, args: object) {
    fail('')
    lock(true)
    note('')
    try {
      const result = await act({ op, space: space.id, ...args })
      if (op === 'policyPreview') {
        preview(result)
        return
      }
      preview(undefined)
      await load()
      await refresh()
      note(op === 'setPolicy' ? '分享策略已更新' : '已撤销所选链接')
    } catch (e) {
      fail((e as Error).message)
      preview(undefined)
    } finally {
      lock(false)
    }
  }
  const list = rows.filter(
    (r) =>
      includes(r.name, file) &&
      includes(r.issuer || '历史分享', issuer) &&
      (expiry === 'all' ||
        (expiry === 'expired'
          ? !r.live
          : expiry === 'permanent'
            ? r.live && !r.share_expires
            : expiry === 'soon'
              ? r.live && r.share_expires && r.share_expires <= Date.now() + 7 * 86400000
              : r.live)),
  )
  const revoke = (handles: string[]) => {
    if (confirm('撤销 ' + handles.length + ' 条外链？所有通过这些链接获得的访问权限也会失效。'))
      run('revokeShares', { handles })
  }
  const handles = list.filter((r) => chosen.includes(r.handle)).map((r) => r.handle)
  return (
    <div className="stack share-manager">
      <strong>
        <LockKeyhole size={16} /> 对外分享策略
      </strong>
      <div className="team-filters">
        <select
          disabled={!owner || busy}
          aria-label="对外分享策略"
          value={policy}
          onChange={(e) => {
            setPolicy(e.target.value as Policy)
            preview(undefined)
            note('')
          }}
        >
          {Object.entries(policies).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        {owner ? (
          <button
            className="primary"
            disabled={busy || policy === space.policy}
            onClick={() => run('policyPreview', { policy })}
          >
            预览变更
          </button>
        ) : (
          <small>仅所有者可修改</small>
        )}
      </div>
      <p>当前策略 · {policies[space.policy]}。受限文件和文件夹始终禁止对外分享。</p>
      {affected && (
        <div className="access-warning">
          新策略将撤销 {affected.length} 条外链。
          {affected.map((a) => (
            <div key={a.id}>{a.name}</div>
          ))}
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              run('setPolicy', { policy, expected: space.policy, revoke: affected.map((a) => a.id) })
            }
          >
            确认应用策略
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      {msg && <p className="feedback">{msg}</p>}
      <strong>分享链接 · {list.length}</strong>
      <div className="team-filters">
        <input placeholder="搜索文件名" value={file} onChange={(e) => setFile(e.target.value)} />
        <input placeholder="分享创建人" value={issuer} onChange={(e) => setIssuer(e.target.value)} />
        <select aria-label="按有效期筛选" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          <option value="all">全部有效期</option>
          <option value="live">有效</option>
          <option value="soon">七天内到期</option>
          <option value="permanent">长期有效</option>
          <option value="expired">已过期</option>
        </select>
      </div>
      {!!list.length && (
        <div className="inline-copy">
          <label>
            <input
              type="checkbox"
              checked={handles.length === list.length}
              onChange={(e) => select(e.target.checked ? list.map((r) => r.handle) : [])}
            />{' '}
            全选当前结果
          </label>
          <button className="danger" disabled={busy || !handles.length} onClick={() => revoke(handles)}>
            批量撤销（{handles.length}）
          </button>
        </div>
      )}
      {list.map((r) => (
        <div className="member-row" key={r.handle}>
          <input
            type="checkbox"
            aria-label={'选择 ' + r.name}
            checked={chosen.includes(r.handle)}
            onChange={(e) =>
              select(e.target.checked ? [...chosen, r.handle] : chosen.filter((id) => id !== r.handle))
            }
          />
          <FileIcon doc={{ name: r.name, size: 0 }} />
          <div className="team-name">
            <strong>{r.name}</strong>
            <small>
              {r.issuer || '历史分享'} · {r.recipients} 人已领取 · {time(r.share_expires)}
              {r.share_expires ? ' 到期' : ''}
            </small>
          </div>
          <span className="role-chip">{r.live ? '有效' : '已过期'}</span>
          <button className="danger" disabled={busy} onClick={() => revoke([r.handle])}>
            撤销
          </button>
        </div>
      ))}
      {!list.length && <p>暂无匹配的分享链接</p>}
    </div>
  )
}
