import { PresentationBuilder } from './PresentationBuilder'
import { DemoTeam, DemoHelp } from './demo/Panel'
import { RequestForm, RequestGate } from './Requests'
import { createRoot } from 'react-dom/client'
import { useState, useEffect, useRef } from 'react'
import {
  Plus,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock3,
  Star,
  Share2,
  FolderClosed,
  UsersRound,
  Tags,
  Trash2,
  Cloud,
  Upload,
  Search,
  LayoutGrid,
  List,
  RefreshCw,
  MoreHorizontal,
  Link2,
  UserRoundPlus,
  Sparkles,
  Menu,
  Check,
  Download,
  Pencil,
  FolderInput,
  RotateCcw,
  X,
  LogOut,
  User,
  ArchiveRestore,
  Tag,
  PanelsTopLeft,
  FolderOpen,
  ShieldCheck,
  LockKeyhole,
  Settings2,
} from 'lucide-react'
import {
  act,
  staticDemo,
  roles,
  setActor,
  sessionChanged,
  post,
  request,
  sendFile,
  canEdit,
  type State,
  type Doc,
  type Space,
  dateGroup,
  timeLabel,
  formatSize,
  fileUrl,
  typeOf,
  colors,
  fileTypes,
  templates,
  ext,
} from './core'
import { DocumentAccess, ShareFile, confirmMove } from './Access'
import { TeamPanel, JoinTeam } from './Team'
import { Auth, AccountSettings, FileIcon, TeamIcon, Drop, Filter, Modal } from './ui'
import { Agent } from './Agent'
import { Blocks, Notifications } from './Blocks'
import { Editor } from './Editor'
import formats from '../shared/formats.json'
import './style.css'

type Dialog = { kind: string; title: string; doc?: Doc; ids?: string[]; template?: string; token?: string }
const views: Record<string, string> = {
  recent: '最近',
  stars: '星标',
  shared: '共享',
  trash: '回收站',
  teams: '团队文档',
  tags: '标签',
}
const reload = () => location.reload()
const baseUrl = import.meta.env.BASE_URL
const editorUrl = (id: string) => baseUrl + '?file=' + encodeURIComponent(id)
function reserveTab() {
  // Open during the user gesture, before waiting for a new document ID.
  const tab = window.open('about:blank', '_blank')
  if (tab) {
    tab.opener = null
    tab.document.title = 'OwlOffice 云文档'
    tab.document.body.textContent = '正在打开文档…'
  }
  return tab
}
function leaveEditor() {
  if (sessionStorage.getItem('owl-launched') === location.search) {
    window.close()
    // Some embedded browsers refuse window.close().
    window.setTimeout(() => location.replace(baseUrl), 200)
  } else location.replace(baseUrl)
}
const getState = (q = ''): Promise<State> => request('/api/state?q=' + encodeURIComponent(q))
function App({ initial }: { initial: State }) {
  const params = new URLSearchParams(location.search)
  const directory = initial.docs.find((d) => d.id === params.get('file') && d.size === null && !d.deleted)
  const [data, setData] = useState(initial)
  const [view, setView] = useState(directory?.space || (params.has('teams') ? 'teams' : 'recent')),
    [folder, setFolder] = useState<string | null>(directory?.id || null)
  const [q, search] = useState(''),
    [filterType, setType] = useState(''),
    [filterPlace, setPlace] = useState(''),
    [filterUser, setUser] = useState('')
  const [modified, setModified] = useState(false),
    [descending, setDesc] = useState(true),
    [grid, setGrid] = useState(false),
    [selected, select] = useState<string[]>([])
  const [agent, setAgent] = useState(innerWidth >= 1150 && localStorage.getItem('owl-agent') !== 'off')
  const [sidebar, setSidebar] = useState(false),
    [teams, setTeams] = useState(true),
    [tags, setTags] = useState(true),
    [personal, setPersonal] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [toast, setToast] = useState(''),
    [refreshing, setRefreshing] = useState(false),
    [working, setWorking] = useState(false)
  const [value, setValue] = useState(''),
    [color, setColor] = useState(0),
    [dest, setDest] = useState(''),
    [link, setLink] = useState(''),
    [managed, manage] = useState(params.get('requests') || '')
  const notifyTimer = useRef(0),
    upload = useRef<HTMLInputElement>(null),
    searchBox = useRef<HTMLInputElement>(null),
    tick = useRef(0)
  const { me, docs, spaces } = data,
    home = spaces[0],
    space = spaces.find((s) => s.id === view),
    currentTag = data.tags.find((t) => t.id === view)
  const locationFor = (doc: Doc) =>
    docs.find((d) => d.id === doc.parent)?.name || spaces.find((s) => s.id === doc.space)?.name || '共享给我'
  const byId = (id: string) => docs.find((d) => d.id === id)
  const crumbs: Doc[] = []
  let parent = folder && byId(folder)
  while (parent) {
    crumbs.unshift(parent)
    parent = parent.parent && byId(parent.parent)
  }
  const query = q.trim().toLowerCase()
  const trash = !query && view === 'trash',
    recent = !query && view === 'recent'
  const teamList = !query && view === 'teams'
  const readOnly =
    !query && (!!space?.archived || space?.role === 'viewer' || (!!folder && byId(folder)?.role === 'viewer'))
  const target = space && !space.archived && space.role !== 'viewer' && !query ? space : home
  const targetParent = !query && target === space ? folder : null
  function notify(text: string) {
    clearTimeout(notifyTimer.current)
    setToast(text)
    notifyTimer.current = window.setTimeout(() => setToast(''), 3200)
  }
  const report = (e: unknown) => notify((e as Error).message)
  async function refresh(term = q) {
    const seq = ++tick.current
    const next = await getState(term.trim())
    if (!next.me || next.me.id !== me.id) {
      reload()
      throw Error('请重新登录')
    }
    if (seq === tick.current) {
      setData(next)
      if (folder && !next.docs.some((d) => d.id === folder && !d.deleted && d.space === view)) setFolder(null)
      if (space && !next.spaces.some((s) => s.id === space.id)) {
        manage('')
        go('teams')
      }
    }
    return next
  }
  async function run(a: object, message?: string) {
    const result = await act(a)
    await refresh()
    if (message) notify(message)
    return result
  }
  function reset() {
    select([])
    setPlace('')
    setUser('')
    setType('')
    setDesc(true)
    setModified(false)
  }
  function go(page: string, dir: string | null = null) {
    if (params.has('file')) history.replaceState(null, '', baseUrl)
    reset()
    setView(page)
    setFolder(dir)
    search('')
    setSidebar(false)
    document.querySelector('.files')?.scrollTo(0, 0)
  }
  function show(d: Dialog, val = '') {
    if (d.kind === 'team' && !me.account) d = { kind: 'bind', title: '设置账号' }
    setDialog(d)
    setValue(val)
    setLink('')
    setColor(0)
    setDest(targetParent || target.id)
    setSidebar(false)
  }
  const close = () => {
    if (dialog?.kind === 'join') history.replaceState(null, '', baseUrl)
    setDialog(null)
  }
  const [teamTab, setTeamTab] = useState<
    | 'members'
    | 'invites'
    | 'shares'
    | 'usage'
    | 'org'
    | 'settings'
    | 'requests'
    | 'myRequests'
    | 'permissionAudit'
  >(params.has('requests') ? (params.has('mine') ? 'myRequests' : 'requests') : 'members')
  const activeTeam = spaces.find((t) => t.id === managed)
  const bind = () => {
    manage('')
    show({ kind: 'bind', title: '绑定账号' })
  }
  function launch(id: string, tab: Window | null) {
    const url = editorUrl(id)
    if (!tab || tab.closed) {
      setDialog({ kind: 'blocked', title: '打开文档' })
      setLink(url)
      return
    }
    tab.sessionStorage.setItem('owl-launched', url.slice(baseUrl.length))
    tab.location.replace(url)
  }
  function open(doc: Doc) {
    if (doc.deleted) return
    if (doc.size === null) {
      go(doc.space, doc.id)
      return
    }
    launch(doc.id, reserveTab())
  }
  function share(doc: Doc) {
    show({ kind: 'share', title: '分享文件', doc })
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      notify('链接已复制')
    } catch {
      notify('请选中链接手动复制')
    }
  }
  function demoHelp() {
    show({ kind: 'demo', title: 'OwlOffice Cloud · 在线演示' })
  }
  function demoApprovals() {
    close()
    setTeamTab('requests')
    manage('product')
    setSidebar(false)
  }
  async function resetDemo() {
    if (!confirm('将清除本浏览器中此 Demo 的全部文件和修改，并恢复示例数据。确定重置？')) return
    try {
      await (await import('./demo/store')).resetDemo(me.id)
    } catch (e) {
      report(e)
    }
  }
  function create(template: string, label: string) {
    if (staticDemo && template === 'blank.owd') {
      window.open('https://jenson-zhang-linghao.github.io/OwlOffice-notion/', '_blank', 'noopener')
      return
    }
    show({ kind: 'create', title: '新建' + label, template }, '未命名' + label)
  }
  async function importFiles(files: FileList | null) {
    if (!files?.length) return
    if (readOnly) {
      notify('当前位置为只读，无法导入文件')
      return
    }
    const all = Array.from(files)
    const errors: string[] = []
    setWorking(true)
    for (const file of all) {
      try {
        await sendFile(
          {
            op: 'upload',
            space: target.id,
            ...(targetParent ? { parent: targetParent } : {}),
            name: file.name,
          },
          file,
        )
      } catch (e) {
        errors.push(file.name + '：' + (e as Error).message)
      }
    }
    await refresh().catch(report)
    setWorking(false)
    if (upload.current) upload.current.value = ''
    go(target.id, targetParent)
    notify(errors.length ? errors.join('，') : '已导入 ' + all.length + ' 个文件')
  }
  function deletion(ids: string[], permanent = false) {
    show({ kind: permanent ? 'purge' : 'delete', title: permanent ? '彻底删除' : '移至回收站', ids })
  }
  const move = (ids: string[]) => show({ kind: 'move', title: '移动到', ids })
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1))
    if (!staticDemo && params.get('join')) {
      show({ kind: 'join', title: '加入团队', token: params.get('join')! })
    }
    const changed = (event: StorageEvent) => {
      if (event.key === 'owl-session') {
        sessionStorage.removeItem('owl-chat-' + me.id)
        reload()
      }
    }
    window.addEventListener('storage', changed)
    window.addEventListener('owl-expired', reload)
    window.addEventListener('hashchange', reload)
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        searchBox.current?.focus()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('storage', changed)
      window.removeEventListener('hashchange', reload)
      window.removeEventListener('owl-expired', reload)
    }
  }, [])
  useEffect(() => {
    const focus = () => refresh().catch(report)
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [q])
  useEffect(() => {
    reset()
    const timer = setTimeout(() => refresh(q).catch(report), 180)
    return () => clearTimeout(timer)
  }, [q])
  async function submit() {
    if (!dialog || working) return
    const { kind: op, doc, template, ids } = dialog
    const name = value.trim(),
      id = doc?.id
    const destination = byId(dest)
    const path = { space: destination?.space || dest, parent: destination ? dest : null }
    const tab = op === 'create' && template !== 'folder' ? reserveTab() : null
    setWorking(true)
    try {
      if (op === 'team') {
        const id = await run({ op, name, icon: (spaces.length % 3) + 1 })
        go(id)
        manage(id)
        setTeams(true)
      }

      if (op === 'profile' || op === 'rename') {
        const suffix = doc?.size != null ? doc.name.match(/\.[^.]+$/)?.[0] || '' : ''
        await run({
          op,
          id,
          name: name.toLowerCase().endsWith(suffix.toLowerCase()) ? name : name + suffix,
          version: doc?.version,
        })
      }

      if (op === 'tag') {
        const key = await run({ op, name, color })
        setTags(true)
        if (id) await run({ op: 'label', id, tag: key })
      }
      if (op === 'removeTag') {
        await run({ op, id: view })
        go('tags')
      }
      if (op === 'delete' || op === 'purge') {
        await run({ op, ids }, op === 'delete' ? '已移至回收站' : '已彻底删除')
        select([])
      }
      if (op === 'move') {
        const preview = await act({ op: 'movePreview', ids, ...path })
        if (!confirmMove(preview)) return
        await run({ op, ids, ...path, preview }, '已移动')
        go(path.space, path.parent)
      }
      if (op === 'create') {
        const suffix = template === 'folder' ? '' : '.' + ext(template!)
        const key = await act({
          op,
          ...path,
          template,
          name: name.toLowerCase().endsWith(suffix) ? name : name + suffix,
        })
        close()
        if (template === 'folder') go(path.space, path.parent)
        else launch(key, tab)
        await refresh().catch(report)
        return
      }
      close()
    } catch (e) {
      tab?.close()
      report(e)
    } finally {
      setWorking(false)
    }
  }
  const base = docs.filter((d) => {
    if (trash) return d.deleted
    if (d.deleted) return false
    if (query) return [d.name, d.author].some((x) => x.toLowerCase().includes(query)) || d.matched
    if (recent) return d.size !== null
    if (view === 'stars') return d.star
    if (view === 'shared') return d.shared
    if (view === 'tags') return d.tag
    if (currentTag) return d.tag === view
    return d.space === view && d.parent === folder
  })
  const stamp = (d: Doc) => (recent && !modified ? Math.max(d.changed, d.visited || 0) : d.changed)
  const list = base
    .filter(
      (d) =>
        (!filterType || typeOf(d)[0] === filterType) &&
        (!filterPlace || d.space === filterPlace) &&
        (!filterUser || d.creator === filterUser),
    )
    .sort(
      (a, b) =>
        (space && !query ? Number(b.size === null) - Number(a.size === null) : 0) ||
        (descending ? -1 : 1) * (stamp(a) - stamp(b)),
    )
  const groups = recent ? Array.from(new Set(list.map((d) => dateGroup(stamp(d))))) : ['']
  const mark = (d: Doc) =>
    run({ op: 'star', id: d.id, star: !d.star }, d.star ? '已取消星标' : '已添加星标').catch(report)
  const selection = selected.map((id) => byId(id)).filter((d) => !!d)
  const places = spaces.filter((s) => !s.archived && s.role !== 'viewer')
  function folderOptions(s: Space, p: string | null = null, depth = 1): React.ReactNode {
    return docs
      .filter(
        (d) =>
          d.space === s.id &&
          d.size === null &&
          canEdit(d) &&
          !d.deleted &&
          d.parent === p &&
          !dialog?.ids?.includes(d.id),
      )
      .map((d) => [
        <option key={d.id} value={d.id}>
          {'　'.repeat(depth) + '└ ' + d.name}
        </option>,
        folderOptions(s, d.id, depth + 1),
      ])
  }
  const fileRow = (d: Doc) => {
    const checked = selected.includes(d.id),
      tag = data.tags.find((t) => t.id === d.tag),
      edit = canEdit(d),
      team = spaces.find((t) => !t.personal && t.id === d.space)
    return (
      <div
        key={d.id}
        className={'file-row columns' + (checked ? ' checked' : '')}
        onDoubleClick={(e) => {
          if (!(e.target as Element).closest('button, input, a')) open(d)
        }}
      >
        <div className="filename">
          <input
            aria-label={'选择 ' + d.name}
            type="checkbox"
            checked={checked}
            onChange={() => select(checked ? selected.filter((x) => x !== d.id) : [...selected, d.id])}
          />
          <button
            className="open-file"
            title={d.name}
            onClick={(e) => {
              if (e.detail < 2) open(d)
            }}
          >
            <FileIcon doc={d} />
            <span>{d.name}</span>
          </button>
          {!trash && d.restricted && (
            <button
              className="scope-lock"
              title="查看访问限制"
              onClick={() => show({ kind: 'inspect', doc: d, title: '权限检查' })}
            >
              <LockKeyhole size={14} />
            </button>
          )}
          {!trash && (
            <button
              title={d.star ? '取消星标' : '添加星标'}
              className={'star ' + (d.star ? 'gold' : '')}
              onClick={() => mark(d)}
            >
              <Star size={15} fill={d.star ? 'currentColor' : 'none'} />
            </button>
          )}
          {d.shared && !trash && <Link2 size={14} className="muted" />}
          {!trash && (
            <button
              className={'label ' + (tag ? '' : 'add')}
              style={tag ? { color: colors[tag.color], background: colors[tag.color] + '17' } : {}}
              onClick={() => show({ kind: 'label', doc: d, title: '设置标签' })}
            >
              {tag?.name || '+ 标签'}
            </button>
          )}
        </div>
        <button className="place" disabled={!d.role || trash} onClick={() => go(d.space, d.parent)}>
          {locationFor(d)}
        </button>
        <span className="author">{d.creator === me.id ? '我' : d.author}</span>
        <span className="time" title={new Date(d.changed).toLocaleString()}>
          {timeLabel(d.changed)}
        </span>
        <div className="row-buttons">
          {trash ? (
            <>
              <button
                title="还原"
                className="icon"
                onClick={() => run({ op: 'restore', id: d.id }, '已还原').catch(report)}
              >
                <RotateCcw />
              </button>
              {d.role === 'owner' && (
                <button title="彻底删除" className="icon" onClick={() => deletion([d.id], true)}>
                  <Trash2 />
                </button>
              )}
            </>
          ) : (
            <>
              {!staticDemo && edit && d.size !== null && (
                <button title="分享" className="icon share" onClick={() => share(d)}>
                  <Share2 />
                </button>
              )}
              <Drop trigger={<MoreHorizontal size={19} />} align="right" title="更多操作">
                <button onClick={() => open(d)}>
                  <FolderOpen />
                  打开
                </button>
                {!staticDemo && edit && d.size !== null && (
                  <button onClick={() => share(d)}>
                    <Share2 />
                    分享
                  </button>
                )}
                {!staticDemo && team && !team.archived && d.size === null && (
                  <button
                    onClick={() =>
                      navigator.clipboard
                        .writeText(location.origin + editorUrl(d.id))
                        .then(() => notify('已复制内部链接'))
                        .catch(report)
                    }
                  >
                    <Link2 />
                    复制内部链接
                  </button>
                )}
                {team && !team.archived && team.role === 'editor' && d.role === 'viewer' && (
                  <button onClick={() => show({ kind: 'request', doc: d, title: '申请编辑权限' })}>
                    <LockKeyhole />
                    申请编辑权限
                  </button>
                )}
                {team && !team.archived && ['owner', 'admin'].includes(team.role) && (
                  <button
                    onClick={() =>
                      show({
                        kind: 'folderAccess',
                        doc: d,
                        title: d.size === null ? '文件夹权限' : '文件权限',
                      })
                    }
                  >
                    <LockKeyhole />
                    {d.size === null ? '文件夹权限' : '文件权限'}
                  </button>
                )}
                {team && (
                  <button onClick={() => show({ kind: 'inspect', doc: d, title: '权限检查' })}>
                    <ShieldCheck />
                    权限检查
                  </button>
                )}
                <button onClick={() => mark(d)}>
                  <Star />
                  {d.star ? '取消星标' : '添加星标'}
                </button>
                <button onClick={() => show({ kind: 'label', doc: d, title: '设置标签' })}>
                  <Tag />
                  设置标签
                </button>
                {d.size !== null && (
                  <a
                    download
                    href={staticDemo ? '#' : fileUrl(d.id)}
                    onClick={
                      staticDemo
                        ? (e) => {
                            e.preventDefault()
                            import('./demo/store').then((m) => m.download(d)).catch(report)
                          }
                        : undefined
                    }
                  >
                    <Download />
                    下载
                  </a>
                )}
                {edit && (
                  <>
                    <hr />
                    <button onClick={() => show({ kind: 'rename', doc: d, title: '重命名' }, d.name)}>
                      <Pencil />
                      重命名
                    </button>
                    <button onClick={() => move([d.id])}>
                      <FolderInput />
                      移动到
                    </button>
                    <button className="danger" onClick={() => deletion([d.id])}>
                      <Trash2 />
                      删除
                    </button>
                  </>
                )}
              </Drop>
            </>
          )}
        </div>
      </div>
    )
  }
  const teamButton = (s: Space) => (
    <button
      key={s.id}
      className={'nav sub ' + (view === s.id && !query ? 'active' : '')}
      onClick={() => go(s.id)}
    >
      <TeamIcon s={s} />
      {s.name}
      {!!s.archived && <small>已归档</small>}
      {s.handover && <small className="danger">待交接</small>}
    </button>
  )
  const toggleAgent = () => {
    localStorage.setItem('owl-agent', agent ? 'off' : 'on')
    setAgent(!agent)
  }
  const kind = dialog?.kind,
    d = dialog?.doc
  const badge = spaces.find((s) => s.id === view) || home
  const filter = (f: (v: string) => void) => (v: string) => {
    select([])
    f(v)
  }
  return (
    <div className="app">
      <header>
        <button className="mobile icon" onClick={() => setSidebar(!sidebar)}>
          <Menu />
        </button>
        <button className="brand" onClick={() => go('recent')}>
          <img src={baseUrl + 'owl.svg'} />
          OwlOffice <i /> <span>云文档</span>
        </button>
        <label className="search">
          <Search size={18} />
          <input
            ref={searchBox}
            placeholder="搜索文件名、正文或创建者"
            value={q}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') search('')
            }}
          />
          {q ? (
            <button className="icon" onClick={() => search('')}>
              <X />
            </button>
          ) : (
            <kbd>⌘ K</kbd>
          )}
        </label>
        <div className="header-right">
          {staticDemo && (
            <button className="demo-info" title="演示说明与重置" onClick={demoHelp}>
              Demo<span> · 仅本机保存</span>
            </button>
          )}
          <button
            className="template"
            onClick={() =>
              readOnly
                ? notify('当前位置为只读，请先切换到个人空间')
                : show({ kind: 'templates', title: '模板库' })
            }
          >
            <PanelsTopLeft size={17} />
            模板库
          </button>
          <i />
          <button className={'agent-toggle ' + (agent ? 'on' : '')} title="Owl 助手" onClick={toggleAgent}>
            <Sparkles size={17} />
            <span>AI 助手</span>
          </button>
          <Drop
            align="right"
            className="account"
            trigger={<span className="avatar">{me.name.slice(0, 1)}</span>}
            title="账号设置"
          >
            <div className="user-info">
              <b>{me.name}</b>
              <small>{me.account || '体验账号'}</small>
            </div>
            <button onClick={() => show({ kind: 'profile', title: '修改昵称' }, me.name)}>
              <User />
              修改昵称
            </button>
            {!me.account && (
              <button onClick={() => show({ kind: 'bind', title: '设置账号' })}>
                <Settings2 />
                设置账号 / 登录
              </button>
            )}
            {!staticDemo && me.account && (
              <button onClick={() => show({ kind: 'security', title: '账号安全' })}>
                <Settings2 />
                账号安全
              </button>
            )}
            {staticDemo ? (
              <>
                <button onClick={demoHelp}>
                  <Settings2 />
                  演示说明
                </button>
                <button onClick={resetDemo}>
                  <RefreshCw />
                  重置示例空间
                </button>
              </>
            ) : (
              <button
                onClick={() =>
                  (me.account || confirm('未绑定账号的体验空间退出后将无法找回。确定退出？')) &&
                  post('/api/auth', { op: 'logout' })
                    .then(() => {
                      sessionChanged()
                      reload()
                    })
                    .catch(report)
                }
              >
                <LogOut />
                退出登录
              </button>
            )}
          </Drop>
        </div>
      </header>
      <div className={'layout ' + (agent ? 'with-agent' : '')}>
        {sidebar && <div className="mobile-cover" onClick={() => setSidebar(false)} />}
        <aside className={'sidebar ' + (sidebar ? 'visible' : '')}>
          <div className="actions">
            {readOnly ? (
              <div className="readonly">当前位置仅可查看</div>
            ) : (
              <>
                <Drop
                  className="new"
                  trigger={
                    <>
                      <Plus size={20} />
                      新建
                      <ChevronDown size={15} />
                    </>
                  }
                >
                  {data.pptgen && (
                    <button onClick={() => show({ kind: 'generate', title: '生成 PPT' })}>
                      <Sparkles color="#e96934" />
                      生成 PPT
                    </button>
                  )}
                  {Object.entries(formats).map(([key, label]) => (
                    <button key={key} onClick={() => create(key === 'folder' ? key : 'blank.' + key, label)}>
                      <FileIcon doc={{ name: 'a.' + key, size: key === 'folder' ? null : 0 }} />
                      {staticDemo && key === 'owd' ? '协同文档演示 ↗' : label}
                    </button>
                  ))}
                  <hr />
                  <button onClick={() => show({ kind: 'team', title: '新建团队' })}>
                    <UsersRound />
                    团队
                  </button>
                </Drop>
                <button className="import" disabled={working} onClick={() => upload.current?.click()}>
                  <Upload size={17} />
                  导入
                </button>
                <input
                  hidden
                  multiple
                  type="file"
                  ref={upload}
                  onChange={(e) => importFiles(e.target.files)}
                />
              </>
            )}
          </div>
          <nav className="scroll">
            {staticDemo ? (
              <button className="nav" onClick={demoApprovals}>
                <ShieldCheck />
                权限审批
              </button>
            ) : (
              <Notifications
                teams={() => {
                  go('teams')
                  void refresh()
                }}
              />
            )}
            {(
              [
                ['recent', Clock3],
                ['stars', Star],
                ['shared', Share2],
              ] as const
            )
              .filter(([id]) => !staticDemo || id !== 'shared')
              .map(([id, Icon]) => (
                <button
                  key={id}
                  className={'nav ' + (view === id && !query ? 'active' : '')}
                  onClick={() => go(id)}
                >
                  <Icon />
                  {views[id]}
                </button>
              ))}
            <hr />
            <div className={'nav group ' + (space?.personal && !query ? 'active' : '')}>
              <button className="expand" title="展开我的文件夹" onClick={() => setPersonal(!personal)}>
                {personal ? <ChevronDown /> : <ChevronRight />}
              </button>
              <button onClick={() => go(home.id)}>
                <FolderClosed />
                我的云文档
              </button>
            </div>
            {personal &&
              docs
                .filter((d) => d.space === home.id && d.size === null && !d.parent && !d.deleted)
                .map((d) => (
                  <button className="nav sub" key={d.id} onClick={() => go(home.id, d.id)}>
                    <FolderClosed />
                    {d.name}
                  </button>
                ))}
            <div className={'nav group ' + (teamList ? 'active' : '')}>
              <button className="expand" title="展开团队" onClick={() => setTeams(!teams)}>
                {teams ? <ChevronDown /> : <ChevronRight />}
              </button>
              <button onClick={() => go('teams')}>
                <UsersRound />
                团队文档
                {!!data.offers.length && <small className="offer-badge">{data.offers.length} 待确认</small>}
              </button>
              <button
                title="新建团队"
                className="icon"
                onClick={() => show({ kind: 'team', title: '新建团队' })}
              >
                <Plus />
              </button>
            </div>
            {teams && spaces.slice(1).map(teamButton)}
            <hr />
            <div className={'nav group ' + (view === 'tags' && !query ? 'active' : '')}>
              <button className="expand" title="展开标签" onClick={() => setTags(!tags)}>
                {tags ? <ChevronDown /> : <ChevronRight />}
              </button>
              <button onClick={() => go('tags')}>
                <Tags />
                标签
              </button>
              <button
                title="新建标签"
                className="icon"
                onClick={() => show({ kind: 'tag', title: '新建标签' })}
              >
                <Plus />
              </button>
            </div>
            {tags &&
              data.tags.map((t) => (
                <button
                  key={t.id}
                  className={'nav sub ' + (view === t.id && !query ? 'active' : '')}
                  onClick={() => go(t.id)}
                >
                  <i className="dot" style={{ background: colors[t.color] }} />
                  {t.name}
                </button>
              ))}
            <hr />
            <button className={'nav ' + (trash ? 'active' : '')} onClick={() => go('trash')}>
              <Trash2 />
              回收站
            </button>
          </nav>
          <div className="storage">
            <div>
              <Cloud size={17} />
              {badge.personal ? '云空间' : '团队空间'}
            </div>
            <div className="track">
              <div style={{ width: (100 * badge.used) / data.quota + '%' }} />
            </div>
            <small>
              {formatSize(badge.used)} / {formatSize(data.quota)}
            </small>
          </div>
        </aside>
        <main
          className="panel"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            importFiles(e.dataTransfer.files)
          }}
        >
          <div className="titlebar">
            <h1>
              {query
                ? '搜索结果'
                : views[view] || currentTag?.name || <button onClick={() => go(view)}>{space?.name}</button>}
              {!query &&
                crumbs.map((c) => (
                  <button key={c.id} onClick={() => go(view, c.id)}>
                    <ChevronRight size={15} />
                    {c.name}
                  </button>
                ))}
            </h1>
            <button
              className={'icon refresh ' + (refreshing ? 'spin' : '')}
              title="刷新"
              onClick={async () => {
                setRefreshing(true)
                await refresh().catch(report)
                setTimeout(() => setRefreshing(false), 500)
              }}
            >
              <RefreshCw />
            </button>
            <div className="grow" />
            {space && !space.personal && !query && (
              <button className="small-button" onClick={() => manage(space.id)}>
                <UserRoundPlus size={16} />
                {space.handover ? '待确认转让' : '团队管理'}
              </button>
            )}
            {currentTag && !query && (
              <button
                className="icon"
                title="删除标签"
                onClick={() => show({ title: '删除标签', kind: 'removeTag' })}
              >
                <Trash2 />
              </button>
            )}
            {teamList ? (
              <button className="primary" onClick={() => show({ kind: 'team', title: '新建团队' })}>
                <Plus size={17} />
                新建团队
              </button>
            ) : (
              <div className="view-mode">
                <button title="列表视图" className={!grid ? 'chosen' : ''} onClick={() => setGrid(false)}>
                  <List />
                </button>
                <button title="网格视图" className={grid ? 'chosen' : ''} onClick={() => setGrid(true)}>
                  <LayoutGrid />
                </button>
              </div>
            )}
          </div>
          {teamList ? (
            <div className="team-list">
              {data.offers.map((i) => (
                <div className="team-offer" key={i.id}>
                  <div className="team-name">
                    <strong>
                      {i.issuer} 邀请你加入「{i.name}」
                    </strong>
                    <small>
                      {[
                        roles[i.role],
                        i.department,
                        i.group_name,
                        new Date(i.expires).toLocaleString('zh-CN') + ' 到期',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                  <button
                    onClick={() => {
                      if (confirm('拒绝加入「' + i.name + '」？'))
                        run({ op: 'answerOffer', id: i.id, accept: false }, '已拒绝邀请').catch(report)
                    }}
                  >
                    拒绝
                  </button>
                  <button
                    className="primary"
                    onClick={() =>
                      run({ op: 'answerOffer', id: i.id, accept: true }, '已加入团队')
                        .then((id) => go(id))
                        .catch(report)
                    }
                  >
                    确认加入
                  </button>
                </div>
              ))}

              {spaces.slice(1).map((s) => (
                <div className="team-tile" key={s.id}>
                  <button onClick={() => go(s.id)}>
                    <TeamIcon s={s} />
                    {s.name}
                    <small>
                      {roles[s.role]} · {s.people} 位成员{s.archived ? ' · 已归档' : ''}
                    </small>
                  </button>
                  <button onClick={() => manage(s.id)}>
                    {s.handover ? '待确认转让' : '团队管理'}
                    <ChevronRight size={16} />
                  </button>
                </div>
              ))}
              {spaces.length === 1 && !data.offers.length && (
                <div className="empty">还没有团队，点击右上角新建团队</div>
              )}
            </div>
          ) : (
            <>
              {selected.length ? (
                <div className="selection">
                  <input
                    type="checkbox"
                    aria-label="全选"
                    checked={selection.length === list.length}
                    onChange={() => select(selection.length === list.length ? [] : list.map((d) => d.id))}
                  />
                  已选 {selected.length} 项
                  {trash ? (
                    <>
                      <button
                        onClick={() =>
                          run({ ids: selected, op: 'restore' }, '已还原')
                            .then(() => select([]))
                            .catch(report)
                        }
                      >
                        <ArchiveRestore />
                        还原
                      </button>
                      {selection.every((d) => d.role === 'owner') && (
                        <button onClick={() => deletion(selected, true)}>彻底删除</button>
                      )}
                    </>
                  ) : (
                    selection.every(canEdit) && (
                      <>
                        <button onClick={() => move(selected)}>
                          <FolderInput />
                          移动
                        </button>
                        <button onClick={() => deletion(selected)}>
                          <Trash2 />
                          删除
                        </button>
                      </>
                    )
                  )}
                  <div className="grow" />
                  <button className="icon" onClick={() => select([])}>
                    <X />
                  </button>
                </div>
              ) : (
                <div className="columns filters">
                  <Filter
                    value={filterType}
                    set={filter(setType)}
                    options={[['', '全部类型'], ...fileTypes.map((t) => [t[0], t[1]])]}
                  />
                  <Filter
                    value={filterPlace}
                    set={filter(setPlace)}
                    options={[['', '全部位置'], ...spaces.map((s) => [s.id, s.name])]}
                  />
                  <Filter
                    value={filterUser}
                    set={filter(setUser)}
                    options={[
                      ['', '创建者'],
                      ...new Map(
                        base.map((d) => [d.creator, d.creator === me.id ? '我' : d.author]),
                      ).entries(),
                    ]}
                  />
                  <button
                    className="sort"
                    onClick={() => {
                      setModified(true)
                      setDesc(!descending)
                    }}
                  >
                    {trash ? '删除时间' : '最后修改'}
                    {descending ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
                  </button>
                </div>
              )}
              <div className={'files scroll ' + (grid ? 'grid' : '')}>
                {groups.map((g) => (
                  <section key={g}>
                    {g && <h3>{g}</h3>}
                    <div className="items">
                      {list.filter((d) => !g || dateGroup(stamp(d)) === g).map(fileRow)}
                    </div>
                  </section>
                ))}
                {!list.length && (
                  <div className="empty">
                    <FolderOpen size={52} strokeWidth={1.25} />
                    {query || filterPlace || filterUser || filterType
                      ? '没有匹配的文件'
                      : trash
                        ? '回收站为空'
                        : view === 'shared'
                          ? '分享或接收的文件会显示在这里'
                          : view === 'stars'
                            ? '点击文档旁的星号，添加星标'
                            : view === 'tags' || currentTag
                              ? '还没有标记的文件'
                              : '这里还没有文件'}
                  </div>
                )}
              </div>
            </>
          )}
        </main>
        {agent && (
          <Agent
            data={data}
            space={!query ? space?.name : undefined}
            close={toggleAgent}
            refresh={refresh}
            open={open}
            manage={(id, tab) => {
              setTeamTab(tab)
              manage(id)
            }}
          />
        )}
      </div>
      {activeTeam && staticDemo && (
        <DemoTeam
          key={activeTeam.id}
          owner={me.name}
          initial={teamTab}
          space={activeTeam}
          close={() => {
            manage('')
            setTeamTab('members')
          }}
          refresh={refresh}
        />
      )}
      {activeTeam && !staticDemo && (
        <TeamPanel
          key={activeTeam.id + activeTeam.role + activeTeam.archived}
          space={activeTeam}
          me={me}
          refresh={refresh}
          initial={teamTab}
          close={() => {
            if (params.has('requests')) history.replaceState(null, '', baseUrl)
            setTeamTab('members')
            manage('')
          }}
          left={() => {
            manage('')
            go('teams')
          }}
          bind={bind}
        />
      )}
      {dialog &&
        (kind === 'security' ? (
          <AccountSettings
            close={close}
            done={() => {
              close()
              notify('账号安全设置已更新')
            }}
          />
        ) : kind === 'join' ? (
          <JoinTeam
            token={dialog.token!}
            inviteOnly={data.inviteOnly}
            me={me}
            close={close}
            joined={(id) => {
              close()
              go(id)
              void refresh().catch(report)
              notify('已加入团队')
            }}
          />
        ) : kind === 'bind' ? (
          <Auth initial="bind" inviteOnly={data.inviteOnly} display={me.name} cancel={close} done={reload} />
        ) : (
          <Modal close={close} title={dialog.title}>
            {kind === 'generate' ? (
              <PresentationBuilder
                model={data.model}
                space={target.id}
                parent={targetParent}
                location={target.name + (targetParent ? ' / ' + byId(targetParent)?.name : '')}
                generate={async (payload) => {
                  const tab = reserveTab()
                  try {
                    const { id } = await post('/api/presentation', payload)
                    close()
                    launch(id, tab)
                    void refresh().catch(report)
                  } catch (e) {
                    tab?.close()
                    throw e
                  }
                }}
              />
            ) : staticDemo && kind === 'demo' ? (
              <DemoHelp reset={resetDemo} review={demoApprovals} />
            ) : kind === 'blocked' ? (
              <div className="stack">
                <p>编辑器标签页未打开，请点击下方链接继续。</p>
                <a href={link} className="primary" target="_blank" rel="noopener" onClick={close}>
                  在新标签页打开
                </a>
              </div>
            ) : kind === 'templates' ? (
              <div className="templates">
                {templates.map(([name, template]) => (
                  <button
                    key={name}
                    onClick={() => show({ kind: 'create', title: '使用模板', template }, name)}
                  >
                    <FileIcon doc={{ name: template, size: 0 }} />
                    {name}
                  </button>
                ))}
              </div>
            ) : kind === 'label' && d ? (
              <div className="stack">
                {data.tags.map((t) => (
                  <button
                    key={t.id}
                    onClick={() =>
                      run({ op: 'label', id: d.id, tag: d.tag === t.id ? null : t.id })
                        .then(close)
                        .catch(report)
                    }
                  >
                    <i className="dot" style={{ background: colors[t.color] }} />
                    {t.name}
                    {d.tag === t.id && <Check size={15} />}
                  </button>
                ))}
                <hr />
                <button onClick={() => show({ kind: 'tag', doc: d, title: '新建标签' })}>
                  <Plus size={16} />
                  新建标签
                </button>
              </div>
            ) : kind === 'share' && d && byId(d.id) && spaces.some((s) => s.id === d.space) ? (
              <ShareFile
                doc={byId(d.id)!}
                space={spaces.find((s) => s.id === d.space)!}
                close={close}
                copy={copy}
                run={run}
              />
            ) : kind === 'share' ? (
              <p>文件已移除或没有访问权限</p>
            ) : kind === 'request' && d ? (
              <RequestForm id={d.id} />
            ) : (kind === 'folderAccess' || kind === 'inspect') && d ? (
              <DocumentAccess doc={d} edit={kind === 'folderAccess'} close={close} refresh={refresh} />
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  submit()
                }}
              >
                {kind === 'removeTag' ? (
                  <p>删除标签「{currentTag?.name}」？已标记的文件会保留。</p>
                ) : kind === 'delete' || kind === 'purge' ? (
                  <p>
                    确定将所选 {dialog.ids?.length} 项
                    {kind === 'delete' ? '移至回收站？分享链接会失效。' : '彻底删除？此操作无法撤销。'}
                  </p>
                ) : (
                  kind !== 'move' && (
                    <input
                      autoFocus
                      required
                      placeholder="请输入名称"
                      maxLength={150}
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      onFocus={(e) => {
                        const n = e.currentTarget
                        if (kind === 'rename' && d?.size != null && n.value.lastIndexOf('.') > 0)
                          n.setSelectionRange(0, n.value.lastIndexOf('.'))
                        else n.select()
                      }}
                    />
                  )
                )}
                {kind === 'tag' && (
                  <div className="colors">
                    {colors.map((c, i) => (
                      <button
                        type="button"
                        aria-label={'颜色 ' + i}
                        key={i}
                        style={{ background: c }}
                        onClick={() => setColor(i)}
                      >
                        {color === i && <Check size={15} />}
                      </button>
                    ))}
                  </div>
                )}
                {(kind === 'move' || kind === 'create') && (
                  <>
                    <label>保存位置</label>
                    <select value={dest} onChange={(e) => setDest(e.target.value)}>
                      {places.map((s) => (
                        <optgroup key={s.id} label={s.name}>
                          <option value={s.id}>{s.name}</option>
                          {folderOptions(s)}
                        </optgroup>
                      ))}
                    </select>
                    {kind === 'move' && <small>跨空间移动会变更访问权限，并取消原有分享链接。</small>}
                  </>
                )}
                <div className="footer">
                  <button type="button" onClick={close}>
                    取消
                  </button>
                  <button
                    className={'primary ' + (['removeTag', 'delete', 'purge'].includes(kind!) ? 'red' : '')}
                    disabled={working}
                  >
                    {kind === 'create' ? '创建' : '确定'}
                  </button>
                </div>
              </form>
            )}
          </Modal>
        ))}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
getState()
  .then(async (state) => {
    if (!state.me)
      return root.render(
        <Auth initial="login" demo={state.demo} inviteOnly={state.inviteOnly} done={reload} />,
      )
    setActor(state.me.id)
    const share = new URLSearchParams(location.hash.slice(1)).get('share')
    let id = new URLSearchParams(location.search).get('file')
    if (!staticDemo && share) {
      id = await act({ op: 'receive', token: share })
      history.replaceState(null, '', editorUrl(id!))
      state = await getState()
    }
    if (id === null) return root.render(<App initial={state} />)
    const doc = state.docs.find((d) => d.id === id && !d.deleted)
    if (!doc && staticDemo) throw Error('此浏览器中没有该文件，可能已删除或已重置示例空间。')
    if (!doc) return root.render(<RequestGate id={id} />)
    if (doc.size === null) return root.render(<App initial={state} />)
    document.title = doc.name + (canEdit(doc) ? '' : '（只读）') + ' · OwlOffice'
    if (!share) void act({ op: 'visit', id }).catch(() => {})
    if (typeOf(doc)[0] === 'owd') return root.render(<Blocks doc={doc} initial={state} back={leaveEditor} />)
    root.render(
      <Editor
        doc={doc}
        me={state.me}
        model={state.model}
        team={state.spaces.some((s) => s.id === doc.space && !s.personal)}
      />,
    )
  })
  .catch((e) =>
    root.render(
      <div className="empty">
        {e.message}
        <button onClick={reload}>重试</button>
        <button onClick={leaveEditor}>返回工作台</button>
      </div>,
    ),
  )
