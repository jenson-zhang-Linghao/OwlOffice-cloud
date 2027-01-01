export const staticDemo = import.meta.env.MODE === 'demo'
export type Role = 'owner' | 'admin' | 'editor' | 'viewer'
export type Policy = 'editors' | 'managers' | 'internal'
export type Space = {
  archived: number | null
  policy: Policy
  id: string
  name: string
  role: Role
  personal: number
  used: number
  icon: number
  people: number
  handover: boolean
  sample: boolean
}
export type Doc = {
  id: string
  seq: number
  name: string
  size: number | null
  parent: string | null
  creator: string
  author: string
  role: Role | null
  space: string
  changed: number
  visited: number | null
  version: number
  star: number
  tag: string | null
  share: string | null
  share_id: string | null
  shared: boolean
  limited: boolean
  restricted: boolean
  publish: boolean
  share_expires: number | null
  deleted: string | null
  matched: number
}
export const roles = { owner: '所有者', admin: '管理员', editor: '编辑者', viewer: '只读者' } as const
export type Member = {
  id: string
  name: string
  role: Role
  department: string | null
  groups: string[]
  joined: number | null
  account: string | null
  bound: boolean
}
export type State = {
  offers: {
    id: string
    name: string
    issuer: string
    expires: number
    role: Role
    department: string | null
    group_name: string | null
  }[]
  demo: boolean
  me: { id: string; name: string; account: string | null }
  spaces: Space[]
  docs: Doc[]
  inviteOnly: boolean
  tags: { id: string; name: string; color: number }[]
  quota: number
  pptgen?: boolean
  model: boolean
}
export const canEdit = (d: Doc) => d.role === 'admin' || d.role === 'editor' || d.role === 'owner'
export const ext = (name: string) => name.match(/\.([^.]+)$/)?.[1].toLowerCase() || ''
export const colors = ['#fb686d', '#4485ff', '#f59d22', '#16b889', '#9459e8', '#8892ab']
export const fileTypes = [
  ['owd', '协同文档', 'owd owldoc', '协', '#5965df'],
  ['docx', '文字文档', 'docx doc', 'W', '#2878fa'],
  ['xlsx', '电子表格', 'xlsx xls csv', 'X', '#0aae72'],
  ['pptx', '演示文稿', 'pptx ppt', 'P', '#ff7142'],
  ['xmind', '思维导图', 'xmind', '脑图', '#ed586a'],
  ['vsdx', '流程图', 'vsdx', '流程', '#089d9f'],
  ['md', 'Markdown', 'md markdown mkd mdown', 'M', '#8a5af5'],
  ['txt', '文本笔记', 'txt', 'TXT', '#637fa3'],
  ['pdf', 'PDF 文件', 'pdf', 'PDF', '#ef4556'],
  ['image', '图片', 'png jpg jpeg webp gif bmp', 'IMG', '#05afc6'],
  ['folder', '文件夹', '', '', '#fdb530'],
  ['other', '其他文件', '', '…', '#8293ad'],
]
export function typeOf(d: Pick<Doc, 'name' | 'size'>) {
  const suffix = ext(d.name)
  return (
    fileTypes.find(([key, , extensions]) =>
      d.size === null ? key === 'folder' : extensions && extensions.split(' ').includes(suffix),
    ) || fileTypes.find((t) => t[0] === 'other')!
  )
}
export const templates = [
  ['产品需求文档', 'plan.docx'],
  ['项目例会纪要', 'notes.docx'],
  ['个人工作周报', 'weekly.docx'],
  ['项目进度跟踪表', 'tasks.xlsx'],
  ['市场推广预算表', 'budget.xlsx'],
  ['内容运营排期表', 'calendar.xlsx'],
  ['季度工作总结与计划', 'review.pptx'],
  ['新品发布会策划方案', 'launch.pptx'],
]
export const formatSize = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(0) + ' GB'
export const dateGroup = (time: number) => {
  const today = new Date().setHours(0, 0, 0, 0)
  return time >= today
    ? '今天'
    : time >= new Date(today).setDate(new Date(today).getDate() - 1)
      ? '昨天'
      : '更早'
}
export function timeLabel(time: number) {
  const d = new Date(time),
    group = dateGroup(time),
    t = d.toTimeString().slice(0, 5)
  return group === '今天' ? t : group === '昨天' ? '昨天 ' + t : d.toLocaleDateString('zh-CN')
}
export const fileUrl = (id: string) => '/api/file/' + id
let actor = ''
export function setActor(id: string) {
  actor = id
}
export function sessionChanged() {
  if (actor) sessionStorage.removeItem('owl-chat-' + actor)
  localStorage.setItem('owl-session', String(Date.now()))
}
export const inviteKey = () => new URLSearchParams(location.hash.slice(1)).get('join')
export async function request(path: string, init?: RequestInit) {
  if (staticDemo) return (await import('./demo/store')).localRequest(path, init)
  const headers = new Headers(init?.headers)
  if (actor && path !== '/api/auth' && path !== '/api/state' && !path.startsWith('/api/state?'))
    headers.set('X-Owl-User', actor)
  const response = await fetch(path, { ...init, headers })
  if (response.status === 401) window.dispatchEvent(new Event('owl-expired'))
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(data.error || '操作未完成'), {status:response.status})
  return data
}
export const post = (path: string, body: object) =>
  request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
export const act = async (body: object) => (await post('/api/action', body)).result
export async function sendFile(params: Record<string, string>, file: Blob) {
  if (file.size > 50 * 1024 * 1024) throw Error('单个文件不能超过 50 MB')
  return (
    await request('/api/action?' + new URLSearchParams(params), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    })
  ).result
}
