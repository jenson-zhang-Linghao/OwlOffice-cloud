import { useEffect, useRef, useState } from 'react'
import { MarkdownBrowser, parseLine, parseForms } from '@linghao-ai/markdown-browser'
import {
  ArrowUp,
  ChevronRight,
  CodeXml,
  FolderPlus,
  MessagesSquare,
  RefreshCw,
  Search,
  Sparkles,
  SquarePen,
  Star,
  X,
} from 'lucide-react'
import { staticDemo, act, post, type Doc, type State } from './core'

const createLabels: Record<string, string> = {
  folder: '新建文件夹',
  owd: '新建协同文档',
  docx: '新建文档',
  xlsx: '新建表格',
  pptx: '新建演示',
  md: '新建Markdown',
  txt: '新建文本笔记',
  xmind: '新建脑图',
  vsdx: '新建流程图',
}
const shortcuts = [
  ['查找项目相关文档', Search],
  ['查看我的星标文件', Star],
  ['新建文件夹「工作计划」', FolderPlus],
] as const
type Plan = { op: string; term: string; space?: string; value?: string }
type Message = { text: string; mine?: boolean; docs?: number[] }
function plan(prompt: string, spaces: State['spaces']): Plan {
  const space = spaces.find((s) => prompt.includes(s.name))?.name
  const text = prompt
    .replace(space || '', '')
    .replace(/^(?:请|帮我|给我|在|把|将|为|去|我想|一下|的|中|里|下|\s)+/, '')
    .trim()
  const quoted = text.match(/[“「"《](.+?)[”」"》]/)?.[1]
  const organize = text.match(/^(?:给)?(.+?)(重命名为|改名为|移至|移动到|标记为|添加标签|打上标签)(.+)$/)
  if (organize) {
    const strip = (v: string) => v.replace(/[“「"《”」》]/g, '').trim()
    return {
      op: /名/.test(organize[2]) ? 'rename' : /移/.test(organize[2]) ? 'move' : 'label',
      term: strip(organize[1]),
      value: strip(organize[3]),
      space,
    }
  }
  const create = text.match(
    /(?:新建|创建|建)\s*(?:一个|一份|一张|个)?\s*(文件夹|目录|协同块文档|块文档|协同文档|文档|表格|演示文稿|演示|PPT|流程图|脑图|思维导图|导图|XMind|VSDX|Markdown|MD|文本笔记|PDF)\s*(?:文档|文件)?(?:叫做|叫|名为|名称为|：|:)?(.*)/i,
  )
  if (create?.[1].toLowerCase() === 'pdf') throw Error('请使用「导入」打开已有 PDF 文件。')
  if (create)
    return {
      op:
        (
          {
            文件夹: 'folder',
            目录: 'folder',
            协同块文档: 'owd',
            协同文档: 'owd',
            块文档: 'owd',
            文档: 'docx',
            表格: 'xlsx',
            流程图: 'vsdx',
            vsdx: 'vsdx',
            脑图: 'xmind',
            思维导图: 'xmind',
            导图: 'xmind',
            xmind: 'xmind',
            markdown: 'md',
            md: 'md',
            文本笔记: 'txt',
          } as Record<string, string>
        )[create[1].toLowerCase()] || 'pptx',
      term: quoted || create[2].trim(),
      space,
    }
  if (
    /^(查看|打开|列出|显示|看看|有哪些|查询)?(我|我的)?(全部|最近|星标|共享|分享)(的)?(文档|文件|列表)?[？?]?$/.test(
      text,
    )
  )
    return {
      op: 'list',
      space: text.includes('星标') ? '星标' : /共享|分享/.test(text) ? '共享' : space,
      term: '',
    }
  if (!text && space) return { op: 'list', space, term: '' }
  const op = /取消星标|移除星标/.test(text)
    ? 'unstar'
    : /加.*星标|标星|星标|收藏/.test(text)
      ? 'star'
      : /^打开/.test(text)
        ? 'open'
        : 'search'
  const term =
    quoted ||
    text
      .replace(/^(搜索|查找|找出|查询|查看|找|打开|添加星标|星标|标星|收藏|取消星标)(一下|所有)?/, '')
      .replace(/(添加星标|加星标|取消星标|标星|收藏|相关的?文档|相关的?文件|相关|的文档|的文件)[。？?]?$/, '')
      .trim()
  return { op, term, space }
}
const lines = (md: string) => md.split('\n').filter((line) => /^#\d+\s/.test(line))
const seq = (line: string) => Number(line.match(/^#(\d+)/)?.[1])
const links = (line: string) => parseLine(line).filter((t) => t.kind !== 'field')
const newBrowser = (actor: string) =>
  new MarkdownBrowser({
    url: location.origin,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('X-Owl-User', actor)
      return fetch(input, { ...init, headers, credentials: 'same-origin' })
    },
  })

export function Agent({
  data,
  close,
  refresh,
  open,
  space,
  manage,
}: {
  data: State
  close: () => void
  refresh: () => Promise<State>
  open: (doc: Doc) => void
  space?: string
  manage: (
    id: string,
    tab:
      | 'members'
      | 'invites'
      | 'shares'
      | 'usage'
      | 'org'
      | 'settings'
      | 'requests'
      | 'myRequests'
      | 'permissionAudit',
  ) => void
}) {
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [model, setModel] = useState(false)
  const [md, setMd] = useState(''),
    [inspect, setInspect] = useState(false),
    [feedback, setFeedback] = useState('')
  const cacheKey = 'owl-chat-' + data.me.id
  const [history, setHistory] = useState<Message[]>(() =>
    JSON.parse(sessionStorage.getItem(cacheKey) || '[]'),
  )
  useEffect(() => {
    sessionStorage.setItem(cacheKey, JSON.stringify(history.slice(-60)))
  }, [history])
  const browser = useRef<MarkdownBrowser | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const fields = useRef<Record<string, string>>({})
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [history, busy])
  const bySeq = (n: number) => data.docs.find((d) => d.seq === n)
  async function connect(target = space) {
    const b = newBrowser(data.me.id)
    await b.open('/documents')
    browser.current = b
    if (target) {
      const refs = b.markdown
        .split('\n')
        .filter((l) => l.startsWith('[全部]'))
        .flatMap(links)
        .filter((t) => t.label === target)
      if (refs.length !== 1) throw Error('无法唯一确定当前空间，请在 MDUI 视图选择空间。')
      const result = await b.click(refs[0].ref)
      if (!result.ok) throw Error(result.message)
    }
    return b
  }
  useEffect(() => {
    if (inspect) void inspectPage()
  }, [space])
  async function inspectPage() {
    fields.current = {}
    setMd('')
    setInspect(true)
    setFeedback('')
    setBusy(true)
    try {
      const b = await connect()
      setMd(b.markdown)
    } catch (e) {
      setFeedback((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function execute(line: string, item: ReturnType<typeof links>[number]) {
    const b = browser.current!
    setBusy(true)
    try {
      const controls = parseForms(b.markdown).flat()
      const form = controls.find((c) => c.kind !== 'field' && c.ref === item.ref)?.form
      const values = Object.fromEntries(
        controls
          .filter((c) => c.kind === 'field' && c.form === form)
          .map((c) => (c.kind === 'field' ? [c.name, fields.current[c.name] ?? c.value] : [])),
      )
      const result = item.kind === 'click' ? await b.click(item.ref) : await b.submit(item.ref, values)
      if (result.ok) fields.current = {}
      setFeedback(result.message)
      setMd(b.markdown)
      if (result.ok) {
        await refresh()
        const d = bySeq(seq(line))
        if (item.label === '打开' && d) open(d)
      }
    } catch (e) {
      setFeedback((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function send(prompt: string) {
    if (busy || !prompt.trim()) return
    setHistory((h) => [...h, { text: prompt, mine: true }])
    setText('')
    setBusy(true)
    const say = (text: string, docs?: number[]) => setHistory((h) => [...h, { text, docs }])
    try {
      const named = data.spaces
        .filter((s) => !s.personal && prompt.includes(s.name))
        .sort((a, b) => b.name.length - a.name.length)[0]
      const team = named || data.spaces.find((s) => !s.personal && s.name === space)
      const command = prompt
        .replace(named?.name || '', '')
        .replace(/[「」“”\s？?]/g, '')
        .replace(/^(?:请|帮我|查看|查询|显示|列出|打开|在|的|当前)+/, '')
      if (
        /^(权限审批|权限审计|我的申请|团队成员|成员列表|我的权限|团队权限|待处理邀请|操作记录|团队日志|团队管理|邀请成员|管理成员|转让团队|分享管理|组织管理|空间用量|批量调权|批量导入|归档团队|恢复团队)$/.test(
          command,
        )
      ) {
        if (staticDemo) {
          const current = team || data.spaces[1]
          manage(
            current.id,
            command === '权限审计' ? 'permissionAudit' : command === '权限审批' ? 'requests' : 'members',
          )
          return say('已打开「' + current.name + '」的本机团队演示。')
        }
        if (!team) return say('请先进入一个团队，或在指令中写明团队名称。')
        if (command === '权限审计' || command === '权限审批' || command === '我的申请') {
          if (command !== '我的申请' && !['owner', 'admin'].includes(team.role))
            return say('请联系团队所有者或管理员审批。')
          manage(
            team.id,
            command === '权限审计' ? 'permissionAudit' : command === '我的申请' ? 'myRequests' : 'requests',
          )
          return say('已打开「' + team.name + '」的权限申请面板。')
        }
        if (['组织管理', '空间用量', '批量调权', '批量导入', '归档团队', '恢复团队'].includes(command)) {
          if (!['owner', 'admin'].includes(team.role)) return say('仅团队管理人员可查看。')
          const archive = ['归档团队', '恢复团队'].includes(command)
          if (archive && team.role !== 'owner') return say('仅团队所有者可归档或恢复。')
          manage(team.id, archive ? 'settings' : command === '空间用量' ? 'usage' : 'org')
          return say('已打开「' + team.name + '」的管理面板，请在面板中查看或确认操作。')
        }
        if (team.archived && ['分享管理', '转让团队', '邀请成员'].includes(command))
          return say('团队已归档，仅可查看。')
        if (['团队管理', '邀请成员', '管理成员', '转让团队', '分享管理'].includes(command)) {
          if (command === '分享管理' && !['admin', 'owner'].includes(team.role))
            return say('只有所有者和管理员可以管理分享链接。')
          if (command === '邀请成员' && !['admin', 'owner'].includes(team.role))
            return say('只有所有者和管理员可以邀请成员。')
          manage(team.id, command === '邀请成员' ? 'invites' : command === '分享管理' ? 'shares' : 'members')
          return say('已打开「' + team.name + '」的团队管理，请在面板中核对成员和操作。')
        }
        const b = await connect(team.name)
        const label =
          ({ 成员列表: '团队成员', 团队权限: '我的权限', 团队日志: '操作记录' } as Record<string, string>)[
            command
          ] || command
        const button = b.markdown
          .split('\n')
          .filter((l) => l.startsWith('[团队成员]'))
          .flatMap(links)
          .find((t) => t.label === label)
        if (!button) return say('没有查看权限，请联系团队所有者。')
        const result = await b.click(button.ref)
        return say(result.message)
      }
      const checkName = prompt
        .trim()
        .match(/^(?:权限检查|检查权限|谁可以访问)\s*[「“"]?([^」”"]+)[」”"]?$/)?.[1]
      const task: Plan = checkName
        ? { op: 'inspect', term: checkName.trim() }
        : model
          ? await post('/api/plan', { prompt })
          : plan(prompt.trim(), data.spaces)
      if (staticDemo) {
        const target = data.spaces.find((s) => s.name === (task.space || space)) || data.spaces[0]
        if (Object.hasOwn(createLabels, task.op)) {
          if (task.op === 'owd') return say('从「新建 → 协同文档演示」进入独立协作体验。')
          const title = task.term || '未命名'
          const suffix = task.op === 'folder' ? '' : '.' + task.op
          const name = title.endsWith(suffix) ? title : title + suffix
          const id = await act({
            op: 'create',
            space: target.id,
            name,
            template: task.op === 'folder' ? 'folder' : 'blank' + suffix,
          })
          const next = (await refresh()) as State
          return say('已在「' + target.name + '」新建 ' + name, [next.docs.find((d) => d.id === id)!.seq])
        }
        const rows = data.docs.filter(
          (d) =>
            !d.deleted &&
            (task.space === '星标' ? d.star : !(task.space || space) || d.space === target.id) &&
            (d.name + ' ' + d.author).toLowerCase().includes(task.term.toLowerCase()),
        )
        if (!rows.length) return say('没有找到匹配的文件。')
        if (rows.length === 1) {
          const d = rows[0]
          if (task.op === 'open') open(d)
          if (task.op === 'star' || task.op === 'unstar') {
            await act({ op: 'star', id: d.id, star: task.op === 'star' })
            await refresh()
            return say(task.op === 'star' ? '已添加星标' : '已取消星标', [d.seq])
          }
          if (task.op === 'inspect')
            return say('你是此示例空间的所有者。可在「更多操作 → 权限检查」查看模拟成员权限。', [d.seq])
        }
        return say(
          '找到 ' + rows.length + ' 项，点击下方文件打开。',
          rows.slice(0, 8).map((d) => d.seq),
        )
      }
      const b = await connect()
      async function run(label: string, fields?: Record<string, string>, line?: string) {
        const items = (line ? [line] : b.markdown.split('\n').filter((l) => !l.startsWith('#')))
          .flatMap(links)
          .filter((t) => t.label === label)
        if (items.length > 1) throw Error('有多个同名选项，请在 MDUI 视图中选择。')
        const item = items[0]
        if (!item) throw Error('当前页面没有「' + label + '」操作，请检查权限或切换空间。')
        const receipt = fields ? await b.submit(item.ref, fields) : await b.click(item.ref)
        if (!receipt.ok) throw Error(receipt.message)
        return receipt.message
      }
      if (task.space) {
        if (!['星标', '共享', '回收站', '全部', ...data.spaces.map((s) => s.name)].includes(task.space))
          throw Error('找不到指定的空间。')
        await run(task.space)
      }
      const isCreate = Object.hasOwn(createLabels, task.op)
      if (isCreate) {
        if (!task.term) return say('请告诉我名称，例如「新建文件夹 工作计划」。')
        const target = task.space || space || '我的云文档'
        if (
          (model || target !== '我的云文档') &&
          !window.confirm('在「' + target + '」中' + createLabels[task.op] + '「' + task.term + '」？')
        )
          return say('已取消。')
        const result = await run(createLabels[task.op], { title: task.term })
        await refresh()
        return say(result, lines(b.markdown).slice(0, 1).map(seq))
      }
      if (task.op !== 'list') {
        if (!task.term) return say('请输入文件名或创建者。')
        await run('搜索', { query: task.term })
      }
      let rows = lines(b.markdown)
      if (!rows.length) return say('没有找到匹配的文档。可以换个文件名或创建者再试。')
      if (['inspect', 'open', 'star', 'unstar', 'rename', 'move', 'label'].includes(task.op)) {
        const exact = rows.filter((l) => bySeq(seq(l))?.name === task.term)
        if (exact.length) rows = exact
        if (rows.length !== 1) return say('找到多个匹配项，请指定完整文件名。', rows.map(seq))
        if (task.op === 'inspect') {
          await run('管理', undefined, rows[0])
          return say(await run('权限检查'))
        }
        if (['rename', 'move', 'label'].includes(task.op)) {
          if (!task.value) return say('请指定目标名称。')
          const action =
            task.op === 'rename' ? '重命名' : (task.op === 'move' ? '移至' : '标记为') + task.value
          await run('管理', undefined, rows[0])
          if (
            !confirm(
              '将「' +
                bySeq(seq(rows[0]))?.name +
                '」' +
                (task.op === 'rename' ? '重命名为' + task.value : action) +
                '？',
            )
          )
            return say('已取消。')
          let message = await run(action, task.op === 'rename' ? { newname: task.value } : undefined)
          if (task.op === 'move' && message.startsWith('移动将改变访问范围')) {
            if (!window.confirm(message)) return say('已取消。')
            message = await run('确认移动')
          }
          await refresh()
          return say(message, rows.map(seq))
        }
        const label = task.op === 'open' ? '打开' : task.op === 'star' ? '添加星标' : '取消星标'
        if (!links(rows[0]).some((t) => t.label === label))
          return say(task.op === 'open' ? '请在文件列表中打开文件夹。' : '星标状态已经符合要求。')
        if (model && task.op !== 'open' && !window.confirm(label + '「' + bySeq(seq(rows[0]))?.name + '」？'))
          return say('已取消。')
        const message = await run(label, undefined, rows[0])
        const fresh = await refresh()
        const d = fresh.docs.find((d) => d.seq === seq(rows[0]))
        if (task.op === 'open' && d) open(d)
        return say(message, rows.map(seq))
      }
      const total = b.markdown.match(/共 (\d+) 项/)?.[1] || rows.length
      say(
        '找到 ' + total + ' 项' + (rows.length > 8 ? '，以下是最近修改的 8 项。' : '。'),
        rows.slice(0, 8).map(seq),
      )
    } catch (e) {
      say((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <aside className="agent panel">
      <div className="agent-head">
        <Sparkles size={19} color="#5768ed" fill="#ced2ff" />
        <strong>Owl 助手</strong>
        <span className="agent-pill">Agent</span>
        <div className="grow" />
        {!staticDemo && (
          <button
            className="icon"
            disabled={busy}
            title={inspect ? '返回对话' : 'MDUI 操作'}
            onClick={() => (inspect ? setInspect(false) : inspectPage())}
          >
            {inspect ? <MessagesSquare /> : <CodeXml />}
          </button>
        )}
        <button
          className="icon"
          disabled={busy}
          title={inspect ? '刷新页面' : '新对话'}
          onClick={() => (inspect ? inspectPage() : setHistory([]))}
        >
          {inspect ? <RefreshCw /> : <SquarePen />}
        </button>
        <button title="收起助手" className="icon" onClick={close}>
          <X />
        </button>
      </div>
      {inspect ? (
        <>
          <div className="receipt">{feedback || 'MDUI 操作 · 点击编号执行'}</div>
          <div className="mdl scroll">
            {md.split('\n').map((line, i) => {
              if (!line || line.startsWith(':::') || line.startsWith('导航')) return null
              const field = parseLine(line).find((t) => t.kind === 'field')
              if (field)
                return (
                  <input
                    key={field.name + field.value + browser.current?.page.version}
                    placeholder={
                      field.name === 'query' ? '文件名或创建者' : field.name === 'newname' ? '新名称' : '名称'
                    }
                    defaultValue={field.value}
                    onChange={(e) => (fields.current[field.name] = e.target.value)}
                  />
                )
              return (
                <div className="mdl-row" key={i}>
                  {line.replace(/\[[^\]]+\]\((click|submit):\d+\)/g, '').trim()}
                  <div>
                    {links(line).map((link) => (
                      <button disabled={busy} key={link.ref} onClick={() => execute(line, link)}>
                        {link.ref} {link.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <>
          <div className="conversation scroll">
            {!history.length ? (
              <div className="welcome">
                <img src={import.meta.env.BASE_URL + 'assistant.svg'} alt="" />
                <h2>你好，我是 Owl 助手</h2>
                <p>{staticDemo ? '可在本机查找、新建和星标文档' : '可以帮你查找、创建和整理文档'}</p>
                <div className="suggestions">
                  {shortcuts.map(([tip, Icon], i) => (
                    <button key={tip} onClick={() => send(tip)}>
                      <Icon size={16} color={['#407df4', '#f5a623', '#8c61ea'][i]} />
                      {tip}
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              history.map((m, i) => (
                <div key={i} className={m.mine ? 'bubble mine' : 'bubble'}>
                  {m.text}
                  {m.docs?.map((n) => {
                    const d = bySeq(n)
                    return d && !d.deleted ? (
                      <button key={n} onClick={() => open(d)}>
                        {d.name}
                      </button>
                    ) : null
                  })}
                </div>
              ))
            )}
            {busy && <div className="bubble">正在操作…</div>}
            <div ref={end} />
          </div>
          <div className="composer">
            <textarea
              value={text}
              rows={3}
              maxLength={500}
              placeholder={space ? '在' + space + '中操作…' : '告诉我你想做什么…'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send(text)
                }
              }}
            />
            <div>
              <button
                disabled={!data.model}
                title={data.model ? '模型模式会将输入的指令发送至 DeepSeek' : '可直接使用离线指令'}
                onClick={() => {
                  if (model || confirm('模型模式会将输入的指令发送至 DeepSeek，可能产生费用。是否开启？'))
                    setModel(!model)
                }}
              >
                <Sparkles size={14} />
                {model ? 'DeepSeek' : '本地模式'}
              </button>
              <button className="send" disabled={busy || !text.trim()} onClick={() => send(text)}>
                <ArrowUp size={18} />
              </button>
            </div>
          </div>
        </>
      )}
    </aside>
  )
}
