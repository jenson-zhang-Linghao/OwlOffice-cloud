import { useState, useEffect, useMemo } from 'react'
import { Network, UsersRound, Plus, Pencil, Trash2, Upload, Download, Archive, HardDrive } from 'lucide-react'
import { act, roles, formatSize, typeOf, fileTypes, type Space, type Member } from './core'

type Unit = {
  folders: {
    id: string
    name: string
    level: 'viewer' | 'editor'
    descendants: boolean
    expires: number | null
    deleted: boolean
  }[]
  id: string
  name: string
  parent: string | null
  kind: 'dept' | 'group'
  people: number
}
type Props = { space: Space; refresh: () => Promise<unknown> }
type Impact = {
  proof: string
  links?: number
  folders?: {
    id: string
    name: string
    account: string
    folder: string
    role: 'editor' | 'viewer' | null
    after: 'editor' | 'viewer' | null
  }[]
  rows: {
    account: string
    role?: 'viewer' | 'editor'
    name?: string
    issue?: string
    before?: string
    after?: string
  }[]
}
function parse(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .filter((r) => r.trim())
  const entries = rows.map((line) => {
    const fields: string[] = []
    let quoted = false,
      field = ''
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (c === '"') {
        if (quoted && line[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = !quoted
      } else if (!quoted && /[,，\t]/.test(c)) {
        fields.push(field.trim())
        field = ''
      } else field += c
    }
    fields.push(field.trim())
    const [account, r] = fields
    const role =
      quoted || fields.length > 2
        ? 'invalid'
        : !r || r === '只读者' || r === '只读'
          ? 'viewer'
          : r === '编辑者'
            ? 'editor'
            : r
    return { account, role }
  })
  if (['账号', 'account'].includes(entries[0]?.account) && ['角色', 'role'].includes(entries[0]?.role))
    entries.shift()
  return entries
}
export function Organization({ space, refresh }: Props) {
  const [units, setUnits] = useState<Unit[]>([]),
    [unit, setUnit] = useState(''),
    [q, search] = useState(''),
    [page, setPage] = useState(0),
    [rev, bump] = useState(0)
  const [list, setList] = useState<{ rows: Member[]; more: boolean }>(),
    [selected, select] = useState<string[]>([])
  const [mode, modeTo] = useState<'members' | 'import' | 'edit'>('members'),
    [draft, edit] = useState<Partial<Unit>>({})
  const [action, setAction] = useState('role'),
    [value, setValue] = useState('viewer'),
    [text, fill] = useState(''),
    [dept, setDept] = useState(''),
    [group, setGroup] = useState('')
  const [preview, review] = useState<Impact>(),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [message, note] = useState('')
  const active = units.find((u) => u.id === unit),
    groups = units.filter((u) => u.kind === 'group')
  const depts = useMemo(() => {
    const children = new Map<string | null, Unit[]>()
    for (const u of units) {
      if (u.kind !== 'dept') continue
      if (!children.has(u.parent)) children.set(u.parent, [])
      children.get(u.parent)!.push(u)
    }
    function tree(parent: string | null, path: string): Unit[] {
      return (children.get(parent) || []).flatMap((u) => [
        { ...u, name: path + u.name },
        ...tree(u.id, path + u.name + ' / '),
      ])
    }
    return tree(null, '')
  }, [units])
  const chosen =
    unit === 'none' ? '未分配部门' : depts.find((d) => d.id === unit)?.name || active?.name || '全部成员'
  function reset() {
    modeTo('members')
    review(undefined)
    fail('')
    note('')
    select([])
    search('')
    setPage(0)
  }
  function choose(id: string) {
    reset()
    setUnit(id)
  }
  useEffect(() => {
    let live = true
    act({ op: 'organization', space: space.id })
      .then((data) => {
        if (live) setUnits(data)
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [space.id, rev])
  useEffect(() => {
    let live = true
    setList(undefined)
    const timer = setTimeout(
      () =>
        act({ op: 'teamInfo', space: space.id, tab: 'members', q, page, unit })
          .then((r) => {
            if (live) setList(r)
          })
          .catch((e) => {
            if (live) fail(e.message)
          }),
      q ? 180 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, page, unit, rev, space.id])
  async function selectAll() {
    lock(true)
    fail('')
    try {
      select(
        await act({
          op: 'teamInfo',
          space: space.id,
          tab: 'members',
          q,
          unit,
          selectAll: true,
          basicOnly: action === 'role',
        }),
      )
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  const proceed = async (op: string, args: object) => {
    if (busy) return
    lock(true)
    fail('')
    note('')
    try {
      let r = await act({ op, space: space.id, ...args })
      if (op === 'unitSave' && r?.proof) {
        const detail = r.folders.map(
          (f: NonNullable<Impact['folders']>[number]) =>
            f.account +
            ' · ' +
            f.name +
            '  ' +
            (f.role ? roles[f.role] : '无权限') +
            ' → ' +
            (f.after ? roles[f.after] : '无权限'),
        )
        if (
          !confirm(
            '确定调整上级部门？涉及 ' + detail.length + ' 项受限文件及文件夹权限变化。\n' + detail.join('\n'),
          )
        )
          return
        r = await act({ op, space: space.id, ...args, proof: r.proof })
      }
      if (r?.proof) {
        review(r)
        return
      }
      reset()
      if (op === 'unitSave') setUnit(r)
      if (op === 'unitDelete') {
        setUnit('')
        setAction('role')
        setValue('viewer')
      }
      if (op === 'importMembers') fill('')
      note(
        op === 'batch'
          ? '已更新 ' + r + ' 位成员'
          : op === 'importMembers'
            ? '已发送 ' + r + ' 份站内邀请，可在邀请管理中查看'
            : '组织已更新',
      )
      bump((n) => n + 1)
      await refresh()
    } catch (e) {
      review(undefined)
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  const members = list?.rows || []
  const eligible = members.filter((m) => action !== 'role' || ['viewer', 'editor'].includes(m.role))
  const options = (items: Unit[]) =>
    items.map((u) => (
      <option key={u.id} value={u.id}>
        {u.name}
      </option>
    ))
  const button = (id: string, title: string, n?: number) => (
    <button key={id} aria-current={id === unit} title={title} onClick={() => choose(id)}>
      <span>{title}</span>
      {n !== undefined && <small>{n}</small>}
    </button>
  )
  const start = (data: Partial<Unit>) => {
    reset()
    edit(data)
    modeTo('edit')
  }
  const previous = { id: active?.id, kind: active?.kind, expected: active?.name, previous: active?.parent }
  const isImport = mode === 'import'
  const batch = () =>
    isImport
      ? proceed('importMembers', { entries: parse(text), department: dept, group, proof: preview?.proof })
      : proceed('batch', { action, value, ids: selected, proof: preview?.proof })
  const count = preview?.rows.filter((r) => !r.issue).length || 0
  const readonly = !!space.archived
  return (
    <div className="org-layout">
      <fieldset className="org-sidebar" disabled={busy}>
        {button('', '全部成员', space.people)}
        <h4>
          <Network size={15} />
          部门
          {!readonly && (
            <button
              title="新建部门"
              onClick={() => start({ kind: 'dept', parent: active?.kind === 'dept' ? unit : null })}
            >
              <Plus size={16} />
            </button>
          )}
        </h4>
        {button('none', '未分配部门')}
        {depts.map((d) => button(d.id, d.name, d.people))}
        <h4>
          <UsersRound size={15} />
          成员组
          {!readonly && (
            <button title="新建成员组" onClick={() => start({ kind: 'group' })}>
              <Plus size={16} />
            </button>
          )}
        </h4>
        {groups.map((d) => button(d.id, d.name, d.people))}
        {!groups.length && <small>暂无成员组</small>}
      </fieldset>
      <fieldset className="org-main" disabled={busy}>
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
        {message && (
          <p className="feedback" role="status">
            {message}
          </p>
        )}
        {preview ? (
          <div className="stack">
            <strong>
              {space.name} · {isImport ? '导入预览' : '批量变更预览'}
            </strong>
            <p>
              {isImport
                ? '将发送 ' +
                  count +
                  ' 份站内邀请，跳过 ' +
                  (preview.rows.length - count) +
                  ' 行。接受邀请后加入团队，邀请有效期 24 小时。'
                : '已选 ' + selected.length + ' 人，实际变更 ' + count + ' 人。未变化的成员将跳过。'}
            </p>
            {isImport && (
              <p>
                {depts.find((d) => d.id === dept)?.name || '未分配部门'} ·{' '}
                {groups.find((g) => g.id === group)?.name || '不加入成员组'}
              </p>
            )}
            {!!preview.folders?.length && (
              <details open className="access-warning">
                <summary>受限文件及文件夹权限变化 · {preview.folders.length} 项</summary>
                <div className="folder-effects scroll">
                  {preview.folders.map((f) => (
                    <div key={f.id + f.folder}>
                      {f.account} · {f.name}　{f.role ? roles[f.role] : '无权限'} →{' '}
                      {f.after ? roles[f.after] : '无权限'}
                    </div>
                  ))}
                </div>
              </details>
            )}
            {isImport && (dept || group) && (
              <p>接受邀请后，成员自动获得所选部门和成员组对应的文件及文件夹授权。</p>
            )}
            {!!preview.links && (
              <div className="access-warning">降权将撤销 {preview.links} 条外链，所有持有者均受影响。</div>
            )}
            <div className="access-list scroll">
              {preview.rows.map((r, i) => (
                <div className="member-row" key={i}>
                  <span className="team-name">
                    {r.name && r.name + ' · '}
                    {r.account}
                  </span>
                  <span className={r.issue ? 'danger' : 'role-chip'}>
                    {r.issue || (isImport ? roles[r.role!] : (r.before ? r.before + ' → ' : '') + r.after)}
                  </span>
                </div>
              ))}
            </div>
            <div className="footer">
              <button onClick={() => review(undefined)}>返回修改</button>
              <button className="primary" disabled={!count} onClick={batch}>
                {isImport ? '确认发送邀请' : '确认变更'}
              </button>
            </div>
          </div>
        ) : mode === 'edit' ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              proceed('unitSave', {
                ...(draft.id ? previous : {}),
                kind: draft.kind,
                name: data.get('name'),
                parent: data.get('parent'),
              })
            }}
            key={draft.id || draft.kind}
          >
            <strong>
              {draft.id ? '编辑' : '新建'}
              {draft.kind === 'dept' ? '部门' : '成员组'}
            </strong>
            <label>
              名称
              <input
                required
                autoFocus
                maxLength={40}
                aria-label="组织名称"
                name="name"
                defaultValue={draft.name}
              />
            </label>
            {draft.kind === 'dept' && (
              <label>
                上级部门
                <select name="parent" defaultValue={draft.parent || ''}>
                  <option value="">无上级部门</option>
                  {options(depts.filter((d) => d.id !== draft.id))}
                </select>
              </label>
            )}
            <div className="footer">
              <button type="button" onClick={reset}>
                取消
              </button>
              <button className="primary">保存组织</button>
            </div>
          </form>
        ) : isImport ? (
          <div className="stack">
            <div className="org-head">
              <strong>批量导入</strong>
              <a
                download="团队成员.csv"
                href={
                  'data:text/csv;charset=utf-8,' + encodeURIComponent('\ufeff账号,角色\r\nexample,只读者\r\n')
                }
              >
                <Download size={14} />
                下载模板
              </a>
            </div>
            <p>
              粘贴账号或选择 UTF-8 CSV，每行填写账号和角色，最多 200
              人。角色可填只读者或编辑者，留空默认只读。仅向已注册账号发送站内邀请。
            </p>
            <input
              type="file"
              aria-label="选择 CSV"
              accept=".csv,.txt,.tsv"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                if (file.size > 60000) {
                  fill('')
                  fail('文件超过 60 KB，请分批导入')
                  return
                }
                try {
                  fill(await file.text())
                  fail('')
                } catch {
                  fail('文件读取失败')
                }
              }}
            />
            <textarea
              rows={5}
              aria-label="导入账号"
              placeholder="账号,角色"
              value={text}
              onChange={(e) => fill(e.target.value)}
            />
            <div className="team-filters">
              <select aria-label="导入部门" value={dept} onChange={(e) => setDept(e.target.value)}>
                <option value="">未分配部门</option>
                {options(depts)}
              </select>
              <select aria-label="导入成员组" value={group} onChange={(e) => setGroup(e.target.value)}>
                <option value="">不加入成员组</option>
                {options(groups)}
              </select>
            </div>
            <div className="footer">
              <button onClick={reset}>取消</button>
              <button className="primary" disabled={!text.trim()} onClick={batch}>
                预览导入
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="org-head">
              <strong>{chosen}</strong>
              {!readonly && active && (
                <>
                  <button title="编辑组织" onClick={() => start(active)}>
                    <Pencil size={15} />
                  </button>
                  <button
                    title="删除组织"
                    onClick={() => {
                      if (confirm('删除空的「' + chosen + '」？')) proceed('unitDelete', previous)
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </>
              )}
              {!readonly && (
                <button
                  className="primary"
                  onClick={() => {
                    reset()
                    modeTo('import')
                    setDept(active?.kind === 'dept' ? unit : '')
                    setGroup(active?.kind === 'group' ? unit : '')
                  }}
                >
                  <Upload size={15} />
                  批量导入
                </button>
              )}
            </div>
            {!!active?.folders.length && (
              <details className="unit-folders">
                <summary>文件及文件夹直接授权 · {active.folders.length} 项</summary>
                {active.folders.map((f) => (
                  <p key={f.id + '-' + f.expires}>
                    {f.name} · {roles[f.level]}
                    {f.descendants ? ' · 含下级部门' : ''}
                    {f.expires
                      ? ' · 临时授权 · ' + new Date(f.expires).toLocaleString() + ' 到期'
                      : ' · 长期规则'}
                    {f.deleted ? ' · 回收站' : ''}
                  </p>
                ))}
              </details>
            )}
            <input
              placeholder="搜索昵称或账号"
              value={q}
              onChange={(e) => {
                search(e.target.value)
                setPage(0)
                select([])
              }}
            />
            {!readonly && (
              <div className="org-batch">
                <label>
                  <input
                    type="checkbox"
                    disabled={!eligible.length}
                    checked={!!eligible.length && eligible.every((m) => selected.includes(m.id))}
                    aria-label="选择本页"
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...new Set([...selected, ...eligible.map((m) => m.id)])]
                          : selected.filter((id) => !members.some((m) => m.id === id)),
                      )
                    }
                  />
                  本页
                </label>
                <select
                  aria-label="批量操作"
                  value={action}
                  onChange={(e) => {
                    const key = e.target.value
                    if (key === 'role') select([])
                    setAction(key)
                    setValue(key === 'role' ? 'viewer' : key === 'dept' ? '' : groups[0]?.id || '')
                  }}
                >
                  <option value="role">批量调权</option>
                  <option value="dept">调整部门</option>
                  <option value="add">加入成员组</option>
                  <option value="drop">移出成员组</option>
                </select>
                <select aria-label="调整为" value={value} onChange={(e) => setValue(e.target.value)}>
                  {action === 'role' ? (
                    <>
                      <option value="viewer">只读者</option>
                      <option value="editor">编辑者</option>
                    </>
                  ) : action === 'dept' ? (
                    <>
                      <option value="">未分配部门</option>
                      {options(depts)}
                    </>
                  ) : (
                    <>
                      <option value="">选择成员组</option>
                      {options(groups)}
                    </>
                  )}
                </select>
                <button disabled={!selected.length || (!value && action !== 'dept')} onClick={batch}>
                  预览变更（{selected.length}）
                </button>
              </div>
            )}
            {!readonly && (page > 0 || list?.more) && (
              <div className="org-selection">
                <button onClick={selectAll}>跨页全选匹配成员</button>
                <span>每批最多 200 人</span>
                {!!selected.length && <button onClick={() => select([])}>清空选择</button>}
              </div>
            )}
            <p>
              {readonly
                ? '已归档，组织只读。'
                : action === 'role'
                  ? '批量调权仅适用于编辑者和只读者。管理员请在成员管理中单独调整。'
                  : '调动后，受限文件及文件夹权限会随部门和成员组自动调整。'}
            </p>
            {members.map((m) => (
              <div className="member-row" key={m.id}>
                {!readonly && (
                  <input
                    type="checkbox"
                    aria-label={'选择 ' + (m.account || m.id)}
                    disabled={!eligible.includes(m)}
                    checked={selected.includes(m.id)}
                    onChange={(e) =>
                      select(e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id))
                    }
                  />
                )}
                <div className="team-name">
                  <strong>
                    {m.name} <small>{m.account}</small>
                  </strong>
                  <small>{[m.department || '未分配部门', ...m.groups].join(' · ')}</small>
                </div>
                <span className={'role-chip role-' + m.role}>{roles[m.role]}</span>
              </div>
            ))}
            {list && !members.length && <p className="org-empty">暂无匹配成员</p>}
            {!!(page || list?.more) && (
              <div className="team-tools">
                <button disabled={!page} onClick={() => setPage(page - 1)}>
                  上一页
                </button>
                第 {page + 1} 页
                <button disabled={!list?.more} onClick={() => setPage(page + 1)}>
                  下一页
                </button>
              </div>
            )}
          </>
        )}
      </fieldset>
    </div>
  )
}
type Amount = { files: number; bytes: number }
type Metrics = {
  quota: number
  used: number
  files: number
  folders: number
  trash: number
  trashed: number
  types: (Amount & { ext: string })[]
  people: (Amount & { id: string; name: string })[]
}
export function Usage({ space }: { space: Space }) {
  const [stats, set] = useState<Metrics>(),
    [error, fail] = useState('')
  useEffect(() => {
    act({ op: 'usage', space: space.id })
      .then(set)
      .catch((e) => fail(e.message))
  }, [space.id])
  if (!stats) return <p>{error || '正在统计…'}</p>
  const buckets = new Map<string, Amount>()
  for (const r of stats.types) {
    const [key] = typeOf({ name: 'f.' + r.ext, size: 0 }),
      prev = buckets.get(key)
    buckets.set(key, { bytes: r.bytes + (prev?.bytes || 0), files: r.files + (prev?.files || 0) })
  }
  const ratio = (size: number, total: number) => (total ? (size / total) * 100 : 0)
  const pct = ratio(stats.used, stats.quota)
  const row = (id: string, name: string, r: Amount, color: string) => (
    <div className="usage-line" key={id}>
      <span>{name}</span>
      <small>{r.files} 份</small>
      <div className="meter">
        <i style={{ width: ratio(r.bytes, stats.used) + '%', background: color }} />
      </div>
      <span>{formatSize(r.bytes)}</span>
    </div>
  )
  return (
    <div className="stack usage">
      <div className="usage-summary">
        <div className="org-head">
          <HardDrive size={18} />
          <strong>
            {formatSize(stats.used)} / {formatSize(stats.quota)}
          </strong>
          <span>{pct > 0 && pct < 0.01 ? '不足 0.01' : pct.toFixed(2)}%</span>
        </div>
        <div className="meter">
          <i style={{ width: pct + '%' }} />
        </div>
        <p>
          {stats.files} 份文件 · {stats.folders} 个文件夹 · 剩余 {formatSize(stats.quota - stats.used)}
        </p>
      </div>
      <strong>按文件类型</strong>
      {[...buckets]
        .sort((a, b) => b[1].bytes - a[1].bytes)
        .map(([key, r]) => {
          const spec = fileTypes.find((t) => t[0] === key)!
          return row(key, spec[1], r, spec[4])
        })}
      {row('trash', '回收站', { files: stats.trashed, bytes: stats.trash }, '#99a7bf')}
      <strong>创建者用量前十</strong>
      <p>按在用文件的创建者统计，回收站单独计入团队总用量。横条表示占已用空间的比例。</p>
      {stats.people.map((r) => row(r.id, r.name, r, '#4882f8'))}
      {!stats.people.length && <p>暂无在用文件</p>}
    </div>
  )
}
export function ArchiveControl({ space, refresh }: Props) {
  const [error, fail] = useState(''),
    [busy, lock] = useState(false)
  async function toggle() {
    lock(true)
    fail('')
    try {
      if (space.archived) {
        if (!confirm('恢复「' + space.name + '」的原有成员和文件及文件夹权限？已撤销的邀请及外链不会恢复。'))
          return
        await act({ op: 'restoreTeam', space: space.id, expected: space.archived })
      } else {
        const data = await act({ op: 'archive', space: space.id })
        if (
          !confirm(
            '归档「' +
              space.name +
              '」后，所有成员仅可查看和下载有权访问的文件。尚未保存的修改无法写入。\n将撤销 ' +
              data.invites +
              ' 个有效邀请和 ' +
              data.links +
              ' 条外链，' +
              data.requests +
              ' 条待审批的权限申请将失效。恢复团队时也不会重新启用。确认归档？',
          )
        )
          return
        await act({ op: 'archive', space: space.id, proof: data.proof })
      }
      await refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="archive-control">
      <div className="team-name">
        <strong>
          {space.archived ? '已归档 · ' + new Date(space.archived).toLocaleDateString('zh-CN') : '团队归档'}
        </strong>
        <small>
          {space.archived
            ? '恢复后继续使用原有权限，已撤销的链接不会恢复。'
            : '保留文档和成员，切换为只读，撤销待处理邀请和外链。'}
        </small>
      </div>
      <button disabled={busy} onClick={toggle}>
        <Archive size={15} />
        {space.archived ? '恢复团队' : '归档团队'}
      </button>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
    </div>
  )
}
