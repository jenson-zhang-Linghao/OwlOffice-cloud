import type { Doc, Space, State } from '../core'
import { strToU8, zipSync } from 'fflate'
import { invalidateRequests, permissions, seedPermissions, type Permissions } from './permissions'

const uuid = () => crypto.randomUUID()
type Data = State & Permissions & { seq: number; texts: Record<string, string> }
const base = import.meta.env.BASE_URL
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const open = indexedDB.open('owloffice-cloud-demo-v1', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('workspace')
  open.onerror = () => reject(Error('浏览器无法打开本地存储，请允许使用 IndexedDB。'))
  open.onsuccess = () => resolve(open.result)
})
// Mutations operate on the latest state and blobs in one transaction across tabs.
async function transaction<T>(fn: (store: IDBObjectStore, data?: Data) => T, read = false): Promise<T> {
  const db = await database
  return new Promise((resolve, reject) => {
    const tx = db.transaction('workspace', read ? 'readonly' : 'readwrite')
    const store = tx.objectStore('workspace')
    const request = store.get('state')
    let result: T
    request.onsuccess = () => {
      try {
        result = fn(store, request.result)
      } catch (e) {
        reject(e)
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(Error('浏览器存储失败，请检查剩余空间和隐私设置。'))
  })
}
function space(id: string, name: string, icon: number): Space {
  return {
    id,
    name,
    icon,
    personal: +!icon,
    role: 'owner',
    people: icon ? 3 : 1,
    archived: null,
    handover: false,
    used: 0,
    policy: 'internal',
    sample: true,
  }
}
function file(data: Data, name: string, space: string, blob: Blob | null, parent: string | null = null): Doc {
  const now = Date.now()
  return {
    id: uuid(),
    seq: ++data.seq,
    name,
    space,
    parent,
    size: blob?.size ?? null,
    changed: now,
    visited: now,
    author: data.me.name,
    creator: data.me.id,
    version: 1,
    role: 'owner',
    star: 0,
    tag: null,
    share: null,
    share_id: null,
    shared: false,
    limited: false,
    restricted: false,
    publish: false,
    share_expires: null,
    deleted: null,
    matched: 0,
  }
}
async function template(key: string, name: string) {
  if (key === 'folder') return null
  if (['blank.md', 'blank.txt'].includes(key)) return new Blob([])
  if (key === 'blank.xmind') {
    const id = uuid(),
      json = (o: unknown) => strToU8(JSON.stringify(o))
    return new Blob([
      new Uint8Array(
        zipSync({
          'content.json': json([
            {
              id,
              class: 'sheet',
              title: '画布 1',
              coreVersion: '2.100.0',
              rootTopic: {
                id: uuid(),
                class: 'topic',
                title: name.replace(/\.xmind$/i, ''),
                structureClass: 'org.xmind.ui.map.unbalanced',
              },
            },
          ]),
          'metadata.json': json({ dataStructureVersion: '2', layoutEngineVersion: '3', activeSheetId: id }),
          'manifest.json': json({ 'file-entries': { 'content.json': {}, 'metadata.json': {} } }),
        }),
      ),
    ])
  }
  if (!/^\w+\.(docx|xlsx|pptx|vsdx)$/.test(key)) throw Error('不支持此模板')
  const response = await fetch(base + 'templates/' + key)
  if (!response.ok) throw Error('示例模板加载失败，请刷新重试')
  return response.blob()
}
const samples = [
  ['产品需求文档 V2.0.docx', 'product', 'plan.docx', '重要'],
  ['项目进度跟踪表.xlsx', 'product', 'tasks.xlsx', '项目资料'],
  ['季度工作总结与计划.pptx', 'home', 'review.pptx'],
  ['项目例会纪要.docx', 'product', 'notes.docx'],
  [
    '品牌视觉设计规范.md',
    'design',
    '# 品牌视觉设计规范\n\n## 品牌色\n\n主色使用蓝色，搭配中性灰。\n\n## 排版\n\n正文使用 14 像素，标题采用半粗体。',
    '项目资料',
  ],
  ['市场推广预算表.xlsx', 'market', 'budget.xlsx', '待跟进'],
  ['用户访谈记录.docx', 'design', 'research.docx'],
  ['新品发布会策划方案.pptx', 'market', 'launch.pptx', '重要'],
  ['个人工作周报.docx', 'home', 'weekly.docx'],
  ['内容运营排期表.xlsx', 'market', 'calendar.xlsx', '待跟进'],
  ['设计评审清单.md', 'design', '# 设计评审清单\n\n- [ ] 交互状态\n- [ ] 移动端适配\n- [ ] 无障碍检查'],
  ['灵感备忘录.txt', 'home', '# 灵感备忘录\n\n把想法写在这里。修改会自动保存在此浏览器。'],
]
async function initialize(reset = false) {
  const blobs = await Promise.all(
    samples.map(([name, , key]) => (key.startsWith('#') ? new Blob([key]) : template(key, name))),
  )
  return transaction((store, existing) => {
    if (existing && !reset) return existing
    if (reset) store.clear()
    const data: Data = {
      me: { name: '张明', id: uuid(), account: '本机演示' },
      offers: [],
      demo: true,
      inviteOnly: false,
      model: false,
      quota: 1024 ** 3,
      seq: 0,
      docs: [],
      texts: {},
      tags: ['重要', '项目资料', '待跟进'].map((name, color) => ({ name, color, id: uuid() })),
      spaces: [
        space('home', '我的云文档', 0),
        space('product', '产品研发部', 1),
        space('design', '设计中心', 2),
        space('market', '市场运营部', 3),
      ],
      rules: [],
      requests: [],
      events: [],
    }
    const folder = file(data, '工作资料', 'home', null)
    samples.forEach(([name, team, key, tag], i) => {
      const d = file(data, name, team, blobs[i], i === 8 ? folder.id : null)
      if (team !== 'home' && i % 3) {
        d.author = i % 3 === 1 ? '林晓' : '陈晨'
        d.creator = i % 3 === 1 ? 'lin' : 'chen'
      }
      d.changed = d.visited =
        Date.now() - [2, 24, 57, 121, 840, 1310, 1670, 2110, 3490, 4100, 5500, 6150][i] * 60000
      d.star = +[0, 2, 5].includes(i)
      d.tag = data.tags.find((t) => t.name === tag)?.id || null
      if (key.startsWith('#')) data.texts[d.id] = key
      data.docs.push(d)
      store.put(blobs[i], d.id)
    })
    data.docs.push(folder)
    seedPermissions(data)
    store.put(data, 'state')
    return data
  })
}
export async function resetDemo(userId: string) {
  await initialize(true)
  sessionStorage.removeItem('owl-chat-' + userId)
  location.replace(base)
}
export async function getFile(id: string) {
  const pair = await transaction(
    (store, data) => ({ doc: data?.docs.find((d) => d.id === id && !d.deleted), blob: store.get(id) }),
    true,
  )
  if (!pair.doc || !pair.blob.result) throw Error('文件已被移除，请返回工作台。')
  return new Response(pair.blob.result, { headers: { 'X-File-Version': String(pair.doc.version) } })
}
export async function download(d: Doc) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(await (await getFile(d.id)).blob())
  link.download = d.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}
function branch(data: Data, root: Doc) {
  const rows = [root]
  for (const d of rows) rows.push(...data.docs.filter((f) => f.parent === d.id))
  return rows
}
function validName(data: Data, name: string, space: string, parent: string | null, id?: string) {
  if (!name || name.length > 150 || /[/\\]/.test(name)) throw Error('请输入有效的名称')
  if (
    data.docs.some(
      (d) => !d.deleted && d.space === space && d.parent === parent && d.name === name && d.id !== id,
    )
  )
    throw Error('此位置已有同名文件')
}
type Action = {
  op: string
  id: string
  ids: string[]
  name: string
  space: string
  parent?: string
  template: string
  color: number
  tag: string
  star: boolean
  version: string
}
function change(data: Data, store: IDBObjectStore, a: Action, blob: Blob | null, text: string) {
  const { op, id, space, parent = null } = a
  const name = a.name?.trim()
  if (op === 'profile') {
    if (!name) throw Error('请输入昵称')
    data.me.name = name
    return
  }
  if (op === 'team') {
    if (!name || data.spaces.some((s) => s.name === name)) throw Error('请使用不重复的团队名称')
    const key = uuid()
    data.spaces.push({ ...data.spaces[1], id: key, name, icon: 1 + (data.spaces.length % 3) })
    return key
  }
  if (op === 'tag') {
    if (!name || data.tags.some((t) => t.name === name)) throw Error('请使用不重复的标签名称')
    const key = uuid()
    data.tags.push({ id: key, name, color: a.color })
    return key
  }
  if (op === 'removeTag') {
    data.tags = data.tags.filter((t) => t.id !== id)
    for (const d of data.docs) if (d.tag === id) d.tag = null
    return
  }
  if (['upload', 'create', 'move'].includes(op)) {
    if (
      !data.spaces.some((s) => s.id === space) ||
      (parent &&
        !data.docs.some((d) => d.id === parent && !d.deleted && d.space === space && d.size === null))
    )
      throw Error('目标目录不可用')
  }
  if (op === 'create' || op === 'upload') {
    validName(data, name, space, parent)
    if (/\.(owd|owldoc)$/i.test(name)) throw Error('协同文档请在独立演示中打开')
    const d = file(data, name, space, blob, parent)
    if (blob) store.put(blob, d.id)
    if (text) data.texts[d.id] = text
    data.docs.push(d)
    return d.id
  }
  if (op === 'movePreview') return []
  if (!['visit', 'star', 'label', 'rename', 'save', 'move', 'delete', 'purge', 'restore'].includes(op))
    return permissions(data, a)
  for (const key of a.ids || [id]) {
    const d = data.docs.find((item) => item.id === key)
    if (!d || (d.deleted && !['purge', 'restore'].includes(op))) throw Error('文件不可用，请刷新')
    if (op === 'visit') d.visited = Date.now()
    if (op === 'star') d.star = +a.star
    if (op === 'label') d.tag = a.tag
    if (op === 'save' || op === 'rename') {
      if (d.version !== Number(a.version)) throw Error('文件已更新，请重新打开')
      d.changed = Date.now()
      d.version++
      if (op === 'rename') {
        validName(data, name, d.space, d.parent, d.id)
        if (d.name !== name) invalidateRequests(data, branch(data, d))
        d.name = name
      } else if (blob) {
        store.put(blob, id)
        d.size = blob.size
        data.texts[id] = text
        return d.version
      }
    }
    if (op === 'delete') {
      const tree = branch(data, d)
      invalidateRequests(data, tree)
      for (const f of tree)
        if (!f.deleted) {
          f.deleted = key
          f.changed = Date.now()
        }
    }
    if (op === 'restore') {
      if (d.parent && !data.docs.some((f) => f.id === d.parent && !f.deleted))
        throw Error('请先恢复上级文件夹')
      validName(data, d.name, d.space, d.parent, d.id)
      for (const f of data.docs) if (f.deleted === key) f.deleted = null
    }
    if (op === 'purge') {
      const removed = new Set(branch(data, d).map((f) => f.id))
      data.docs = data.docs.filter((f) => !removed.has(f.id))
      data.rules = data.rules.filter((r) => !removed.has(r.target))
      for (const i of removed) {
        store.delete(i)
        delete data.texts[i]
      }
    }
    if (op === 'move') {
      const tree = branch(data, d)
      if (tree.some((f) => f.id === parent)) throw Error('不能移动到自身或下级目录')
      if (space !== d.space && tree.some((f) => f.limited)) throw Error('跨空间移动前请先解除独立权限')
      validName(data, d.name, space, parent, d.id)
      if (d.parent !== parent || d.space !== space) invalidateRequests(data, tree)
      for (const f of tree) f.space = space
      d.parent = parent
      d.changed = Date.now()
    }
  }
}
export async function localRequest(path: string, init?: RequestInit): Promise<any> {
  const url = new URL(path, location.href)
  if (url.pathname === '/api/state') {
    const data = (await transaction((_, data) => data, true)) ?? (await initialize())
    const query = url.searchParams.get('q')?.toLowerCase()
    for (const s of data.spaces)
      s.used = data.docs.reduce((size, d) => size + (d.space === s.id ? d.size || 0 : 0), 0)
    for (const d of data.docs) {
      d.matched = query && data.texts[d.id]?.toLowerCase().includes(query) ? 1 : 0
      if (d.creator === data.me.id) d.author = data.me.name
      d.restricted = d.limited
      let parent = d.parent
      while (parent) {
        const p = data.docs.find((item) => item.id === parent)
        if (p?.limited) d.restricted = true
        parent = p?.parent || null
      }
    }
    data.docs = data.docs.filter((d) => !d.deleted || d.id === d.deleted)
    return data
  }
  if (url.pathname !== '/api/action') throw Error('此操作需要自托管服务')
  // Files exported by an iframe belong to the editor's own Blob constructor.
  const binary = init?.body && typeof init.body !== 'string' ? (init.body as Blob) : null
  const a: Action = binary ? Object.fromEntries(url.searchParams) : JSON.parse(String(init?.body))
  const blob = a.op === 'create' ? await template(a.template, a.name) : binary
  const text =
    blob && /\.(txt|md|markdown|mkd|mdown|csv)$/i.test(a.name || '') ? await blob.slice(0, 120000).text() : ''
  return transaction((store, data) => {
    if (!data) throw Error('示例空间已重置')
    const result = change(data, store, a, blob, text)
    if (['save', 'create', 'upload', 'move'].includes(a.op))
      for (const s of data.spaces)
        if (data.docs.reduce((n, d) => n + (d.space === s.id ? d.size || 0 : 0), 0) > data.quota)
          throw Error('空间容量不足')
    store.put(data, 'state')
    return { result }
  })
}
