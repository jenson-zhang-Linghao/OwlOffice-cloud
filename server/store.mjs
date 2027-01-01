import { temporarySchema, temporaryService } from './temporary.mjs'
import { promisify } from 'node:util'
import { requestService, requestSchema, requestActions } from './requests.mjs'
import { blockStorage, blockFile, blockSchema, blankBlock } from './generated/blocks.mjs'
import { organizationService, orgActions, orgSchema } from './organization.mjs'
import { accessSchema, accessService, permissionOps, subtree } from './access.mjs'
import pg from 'pg'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID as id, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import { teamActions, teamSchema, teamService } from './teams.mjs'

const token = () => randomBytes(24).toString('hex')
const quota = 1024 ** 3
const derive = promisify(scrypt)
async function matchesPassword(row, value) {
  if (!row?.password || typeof value !== 'string' || value.length > 128) return false
  // Imported accounts retain the standalone scrypt parameters until password change.
  const legacy = /^notion-v1:([a-f0-9]{64})$/.exec(row.salt)
  const actual = legacy
    ? await derive(value, legacy[1], 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 })
    : await derive(value, row.salt, 64)
  return row.password.length === actual.length && timingSafeEqual(row.password, actual)
}
export function check(value, message = '没有操作权限', status = 403) {
  if (!value) throw Object.assign(new Error(message), { status })
  return value
}
function name(value) {
  check(
    typeof value === 'string' && value.trim() && value.length <= 150 && !/[\x00-\x1f\\/]/.test(value),
    '名称不能为空、包含斜杠或超过 150 个字符',
    400,
  )
  return value.trim()
}
function mindMap(title) {
  const sheet = {
    id: id(),
    class: 'sheet',
    title: '画布 1',
    coreVersion: '2.100.0',
    rootTopic: {
      id: id(),
      class: 'topic',
      title: title.replace(/\.xmind$/i, '') || '中心主题',
      structureClass: 'org.xmind.ui.map.unbalanced',
    },
  }
  const json = (value) => strToU8(JSON.stringify(value))
  return Buffer.from(
    zipSync({
      'content.json': json([sheet]),
      'metadata.json': json({
        dataStructureVersion: '2',
        layoutEngineVersion: '3',
        activeSheetId: sheet.id,
        creator: { name: 'OwlOffice' },
      }),
      'manifest.json': json({ 'file-entries': { 'content.json': {}, 'metadata.json': {} } }),
    }),
  )
}
function template(key, title) {
  if (key === 'md' || key === 'blank.md' || key === 'blank.txt') return Buffer.alloc(0)
  if (key === 'blank.xmind') return mindMap(title)
  if (key === 'blank.vsdx') return readFileSync(new URL('../templates/blank.vsdx', import.meta.url))
  if (key === 'folder') return null
  check(
    /^(blank|plan|weekly|notes|research|calendar|tasks|budget|launch|review)\.(docx|pptx|xlsx)$/.test(key),
    '无效模板',
    400,
  )
  try {
    return readFileSync(new URL('../templates/' + key, import.meta.url))
  } catch {
    check(false, '模板不存在', 404)
  }
}
function extract(filename, bytes) {
  if (!bytes) return ''
  if (/\.(md|markdown|mkd|mdown|txt|csv)$/i.test(filename)) return bytes.subarray(0, 120000).toString('utf8')
  if (!/\.(docx|xlsx|pptx|vsdx|xmind)$/i.test(filename)) return ''
  try {
    let remaining = 3e6
    const parts = unzipSync(bytes, {
      filter: (f) =>
        (/^(word\/document|visio\/pages\/page\d+|content|xl\/(sharedStrings|worksheets\/sheet\d+)|ppt\/slides\/slide\d+)\.xml$/.test(
          f.name,
        ) ||
          f.name === 'content.json') &&
        f.originalSize > 0 &&
        (remaining -= f.originalSize) >= 0,
    })
    return Object.values(parts)
      .map((data) => new TextDecoder().decode(data).replace(/<[^>]*>/g, ''))
      .join(' ')
      .slice(0, 120000)
  } catch {
    return ''
  }
}

export async function createStore({
  directory,
  connection,
  schema = 'public',
  inviteOnly = process.env.REGISTRATION_MODE === 'invite',
}) {
  check(/^[a-z_]+$/.test(schema))
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const pool = new pg.Pool({ ...connection, options: '-c search_path=' + schema })
  const current = new AsyncLocalStorage()
  await pool.query(`
    ${schema === 'public' ? '' : 'CREATE SCHEMA IF NOT EXISTS ' + schema + ';'}
    SELECT pg_advisory_xact_lock(832195);
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT, account TEXT UNIQUE, salt TEXT, password BYTEA);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT REFERENCES users, expires BIGINT);
    CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY, name TEXT, icon INTEGER, personal INTEGER, seq BIGSERIAL);
    CREATE TABLE IF NOT EXISTS members(space TEXT REFERENCES spaces, user_id TEXT REFERENCES users, role TEXT, PRIMARY KEY(space,user_id));
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY, space TEXT REFERENCES spaces, role TEXT, expires BIGINT);
    CREATE TABLE IF NOT EXISTS docs(
      id TEXT PRIMARY KEY, space TEXT REFERENCES spaces, parent TEXT, name TEXT, creator TEXT REFERENCES users,
      seq SERIAL UNIQUE, changed BIGINT, version INTEGER DEFAULT 1, path TEXT, size INTEGER, body TEXT, deleted TEXT, share TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS directory ON docs(parent);
    CREATE INDEX IF NOT EXISTS docs_space ON docs(space);
    CREATE INDEX IF NOT EXISTS members_user ON members(user_id);
    CREATE TABLE IF NOT EXISTS marks(
      doc TEXT REFERENCES docs ON DELETE CASCADE, user_id TEXT REFERENCES users, star INTEGER DEFAULT 0,
      tag TEXT, visited BIGINT, link TEXT, PRIMARY KEY(doc,user_id)
    );
    CREATE TABLE IF NOT EXISTS tags(id TEXT PRIMARY KEY,user_id TEXT REFERENCES users,name TEXT,color INTEGER, seq BIGSERIAL);
    ${teamSchema}
    ${orgSchema}
    ${temporarySchema}
    ${accessSchema}
    ${requestSchema}
    ${blockSchema}
  `)
  const query = (sql, ...args) => {
    const client = current.getStore()?.client || pool
    return client.query(sql, args)
  }
  const all = async (...args) => (await query(...args)).rows
  const get = async (...args) => (await all(...args))[0]
  const run = async (...args) => {
    await query(...args)
  }
  async function saveBlob(bytes) {
    if (!bytes) return null
    const path = id()
    await writeFile(join(directory, path), bytes, { flag: 'wx', mode: 0o600 })
    current.getStore().created.push(path)
    return path
  }
  async function transaction(fn) {
    const client = await pool.connect(),
      created = [],
      retired = []
    let cleanup = created
    try {
      await client.query('BEGIN')
      // Serialize tree mutations, quota checks and version checks across server instances.
      await client.query('SELECT pg_advisory_xact_lock(832195)')
      const result = await current.run({ client, created, retired }, fn)
      cleanup = [] // a failed commit acknowledgement may still mean the commit succeeded
      await client.query('COMMIT')
      cleanup = retired
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
      await Promise.all(
        cleanup.map((path) =>
          unlink(join(directory, path)).catch((err) => console.error('文件清理失败', err.message)),
        ),
      )
    }
  }
  async function createSpace(user_id, title, icon, personal = 0) {
    const space = id()
    await run(
      'INSERT INTO spaces(id,name,icon,personal,policy) VALUES ($1,$2,$3,$4,$5)',
      space,
      title,
      icon,
      personal,
      personal ? 'editors' : 'internal',
    )
    await run("INSERT INTO members(space,user_id,role) VALUES ($1,$2,'owner')", space, user_id)
    return space
  }
  async function tag(user_id, title, color) {
    const key = id()
    await run('INSERT INTO tags(id,user_id,name,color) VALUES ($1,$2,$3,$4)', key, user_id, title, color)
    return key
  }
  async function insert(user_id, space, parent, title, data, time = Date.now()) {
    const key = id()
    await run(
      'INSERT INTO docs(id,space,parent,name,creator,changed,path,size,body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      key,
      space,
      parent,
      title,
      user_id,
      time,
      await saveBlob(data),
      data?.length ?? null,
      extract(title, data).replaceAll('\u0000', ''),
    )
    if (data && blockFile(title)) await blocks.snapshot(key, 1, data, 'initial', '初始版本')
    return key
  }
  async function newUser(title) {
    const user_id = id()
    await run('INSERT INTO users(id,name) VALUES ($1,$2)', user_id, title)
    return user_id
  }
  async function guest() {
    const user_id = await newUser('张明'),
      lin = await newUser('林晓'),
      chen = await newUser('陈晨')
    const home = await createSpace(user_id, '我的云文档', 0, 1)
    const dev = await createSpace(user_id, '产品研发部', 1),
      design = await createSpace(user_id, '设计中心', 2),
      market = await createSpace(user_id, '市场运营部', 3)
    await run('UPDATE spaces SET sample=true WHERE id=ANY($1)', [dev, design, market])
    for (const team of [dev, design, market])
      for (const member of [lin, chen])
        await run("INSERT INTO members(space,user_id,role) VALUES ($1,$2,'editor')", team, member)
    const important = await tag(user_id, '重要', 0),
      project = await tag(user_id, '项目资料', 1),
      todo = await tag(user_id, '待跟进', 2)
    const day = new Date().setHours(0, 0, 0, 0)
    const folder = await insert(user_id, home, null, '工作资料', null)
    const samples = [
      ['产品需求文档 V2.0.docx', dev, user_id, 'plan', 1, important],
      ['项目进度跟踪表.xlsx', dev, lin, 'tasks', 0, project],
      ['季度工作总结与计划.pptx', home, user_id, 'review', 1],
      ['项目例会纪要.docx', dev, chen, 'notes'],
      ['品牌视觉设计规范.md', design, chen, null, 0, project],
      ['市场推广预算表.xlsx', market, lin, 'budget', 1, todo],
      ['用户访谈记录.docx', design, user_id, 'research'],
      ['新品发布会策划方案.pptx', market, lin, 'launch', 0, important],
      ['个人工作周报.docx', home, user_id, 'weekly'],
      ['内容运营排期表.xlsx', market, chen, 'calendar', 0, todo],
      ['设计评审清单.md', design, chen, null],
      ['灵感备忘录.md', home, user_id, null],
    ]
    for (const [i, [title, space, creator, key, star = 0, label = null]] of samples.entries()) {
      const time =
        i < 4
          ? Date.now() - Math.floor((Date.now() - day) * [0.035, 0.12, 0.24, 0.37][i])
          : day - 86400000 * (i < 8 ? 1 : i - 6) + (18 - (i % 4) * 2) * 3600000 + ((i * 23) % 60) * 60000
      const data = key
        ? template(key + '.' + title.split('.').pop())
        : Buffer.from(
            '# ' +
              title.slice(0, -3) +
              '\n\n' +
              [
                '## 品牌色\n\n主色使用蓝色，搭配中性灰。\n\n## 排版\n\n正文使用 14 像素，标题采用半粗体。',
                '- [ ] 交互状态\n- [ ] 移动端适配\n- [ ] 无障碍检查',
                '记录新想法和下一步计划。',
              ][i === 4 ? 0 : i === 10 ? 1 : 2],
          )
      const keyId = await insert(creator, space, i === 8 ? folder : null, title, data, time)
      await run(
        'INSERT INTO marks(doc,user_id,star,tag,visited) VALUES ($1,$2,$3,$4,$5)',
        keyId,
        user_id,
        star,
        label,
        time,
      )
    }
    return user_id
  }
  async function userFor(session) {
    return (await get('SELECT user_id FROM sessions WHERE token=$1 AND expires>$2', session, Date.now()))
      ?.user_id
  }
  async function verifyPassword(user, password) {
    const row = await get('SELECT password,salt FROM users WHERE id=$1', user)
    check(await matchesPassword(row, password), '当前密码错误', 400)
  }
  async function authenticate(session, a) {
    return transaction(async () => {
      let user_id = await userFor(session)
      if (a.op === 'password' || a.op === 'logoutOthers') {
        check(user_id, '请重新登录', 401)
        await teams.account(user_id)
        if (a.op === 'password') {
          await verifyPassword(user_id, a.current)
          check(
            typeof a.password === 'string' &&
              a.password.length >= 8 &&
              a.password.length <= 128 &&
              a.current !== a.password,
            '请输入与原密码不同的 8 至 128 位密码',
            400,
          )
          const salt = token()
          await run(
            'UPDATE users SET password=$1,salt=$2 WHERE id=$3',
            scryptSync(a.password, salt, 64),
            salt,
            user_id,
          )
        }
        await run('DELETE FROM sessions WHERE user_id=$1 AND token<>$2', user_id, session)
        if (a.op === 'logoutOthers') return session
      } else if (a.op === 'logout') {
        await run('DELETE FROM sessions WHERE token=$1', session)
        return ''
      } else if (a.op === 'guest') user_id = await guest()
      else {
        const account = name(a.account).toLowerCase()
        check(
          typeof a.password === 'string' && a.password.length >= 8 && a.password.length <= 128,
          '密码需为 8 至 128 位',
          400,
        )
        if (a.op === 'login') {
          const row = await get('SELECT * FROM users WHERE account=$1', account)
          check(await matchesPassword(row, a.password), '账号或密码错误', 400)
          user_id = row.id
        } else {
          check(['register', 'bind'].includes(a.op))
          if (inviteOnly) {
            const invite = await teams.invitation(a.invite)
            check(!invite.registered, '此邀请已用于注册', 409)
          }
          check(!(await get('SELECT id FROM users WHERE account=$1', account)), '该账号已注册', 409)
          if (a.op === 'register') {
            user_id = await newUser(name(a.name))
            await createSpace(user_id, '我的云文档', 0, 1)
          } else check(user_id && !(await get('SELECT account FROM users WHERE id=$1', user_id)).account)
          if (inviteOnly) await run('UPDATE invites SET registered=$1 WHERE token=$2', user_id, a.invite)
          const salt = token()
          await run(
            'UPDATE users SET account=$1,name=$2,salt=$3,password=$4 WHERE id=$5',
            account,
            name(a.name),
            salt,
            scryptSync(a.password, salt, 64),
            user_id,
          )
        }
      }
      const next = token()
      await run('DELETE FROM sessions WHERE token=$1 OR expires<=$2', session, Date.now())
      await run('INSERT INTO sessions VALUES ($1,$2,$3)', next, user_id, Date.now() + 30 * 86400000)
      return next
    })
  }
  const membership = async (user_id, space) =>
    await get(
      "SELECT m.role,s.personal,s.archived::float8 FROM members m JOIN spaces s ON s.id=m.space WHERE m.user_id=$1 AND space=$2 AND m.role IN ('owner','admin','editor','viewer')",
      user_id,
      space,
    )
  const teams = teamService({ check, get, all, run, token, name, membership, verifyPassword })
  const org = organizationService({ check, get, all, run, name, teams, membership, token, quota })
  const temporary = temporaryService({ check, get, all, run, teams, membership })
  const access = accessService({ temporary, check, all, get, run, membership, teams, token })
  async function writable(user_id, space) {
    const member = await membership(user_id, space)
    check(['owner', 'admin', 'editor'].includes(member?.role))
    check(!member.archived, '团队已归档，仅可查看', 409)
    return member
  }
  async function state(user_id, q = '') {
    return {
      quota,
      offers: await org.inbox(user_id),
      me: await get('SELECT id,name,account FROM users WHERE id=$1', user_id),
      spaces: await all(
        `SELECT s.id,s.personal,s.icon,s.sample,s.archived::float8,s.policy,(SELECT count(*)::int FROM members WHERE space=s.id) people,
        EXISTS (SELECT 1 FROM transfers WHERE space=s.id AND target=$1) handover,
        CASE WHEN count(*) OVER (PARTITION BY s.name)>1 THEN s.name||' ('||s.seq||')' ELSE s.name END name,
        m.role,coalesce((SELECT sum(size) FROM docs WHERE space=s.id),0)::float8 used
        FROM spaces s JOIN members m ON m.space=s.id WHERE m.user_id=$1 AND m.role IN ('owner','admin','editor','viewer') ORDER BY s.personal DESC, s.seq`,
        user_id,
      ),
      tags: await all('SELECT * FROM tags WHERE user_id=$1 ORDER BY seq', user_id),
      docs: await all(
        `SELECT d.seq,d.id,d.name,d.parent,d.space,d.creator,d.changed::float8,d.version,d.deleted,
        d.size,u.name author,p.role,mk.star,mk.tag,mk.visited::float8,d.limited,cardinality(d.limits)>0 restricted,
        d.live shared,d.share_expires::float8,d.archived IS NULL AND cloud_publish(d.policy,m.role) AND cardinality(d.limits)=0 publish,
        CASE WHEN d.live AND cloud_publish(d.policy,m.role) THEN d.share END share,
        CASE WHEN d.live AND cloud_publish(d.policy,m.role) THEN d.share_id END share_id,
        CASE WHEN $1::text <> '' THEN strpos(lower(raw.body),lower($1)) END matched
        FROM cloud_docs d JOIN docs raw ON raw.id=d.id JOIN users u ON u.id=d.creator
        LEFT JOIN members m ON m.space=d.space AND m.user_id=$2
        LEFT JOIN marks mk ON mk.doc=d.id AND mk.user_id=$2
        CROSS JOIN LATERAL (SELECT cloud_effective(m.role,$2,d.limits,d.archived) role OFFSET 0) p
        WHERE (m.role IS NOT NULL OR mk.link IS NOT NULL) AND ((p.role IS NOT NULL AND (d.deleted IS NULL OR (d.deleted=d.id AND p.role IN ('owner','admin','editor'))))
        OR (mk.link=d.share AND d.live))`,
        q,
        user_id,
      ),
    }
  }
  async function readable(user_id, key) {
    const d = await access.item(user_id, key)
    check(!d.deleted && (d.role || d.received))
    return d
  }
  async function file(user_id, key) {
    const d = await readable(user_id, key)
    check(!d.folder)
    return { ...d, data: await readFile(join(directory, d.path)) }
  }
  async function checkDirectory(user_id, space, parent) {
    await writable(user_id, space)
    if (parent !== null) {
      const p = await access.item(user_id, parent)
      check(['owner', 'admin', 'editor'].includes(p.role), '目标文件夹不可写')
      check(p.folder && !p.deleted && p.space === space, '目标文件夹不可用', 400)
    }
  }
  async function checkSize(space, delta) {
    const { used } = await get('SELECT coalesce(sum(size),0)::float8 used FROM docs WHERE space=$1', space)
    check(used + delta <= quota, '空间不足，请清理回收站', 413)
  }
  async function mark(user_id, key) {
    await run('INSERT INTO marks(doc,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', key, user_id)
  }
  const requests = requestService({ temporary, check, get, all, run, teams, membership })
  async function action(user_id, a, bytes, session) {
    return transaction(async () => {
      if (session !== undefined) check((await userFor(session)) === user_id, '会话已失效，请重新登录', 401)
      // A move can involve several source teams. Capture them before changing the tree.
      let affected = []
      if (['move', 'delete', 'rename'].includes(a.op) && Array.isArray(a.ids || [a.id]))
        affected = (
          await all('SELECT DISTINCT space FROM docs WHERE id=ANY($1::text[])', a.ids || [a.id])
        ).map((d) => d.space)
      else if (
        [
          'member',
          'leave',
          'respondTransfer',
          'batch',
          'unitSave',
          'unitDelete',
          'archive',
          'setFolder',
          'setFile',
          'reviewRequest',
          'batchReview',
          'revokeTemporary',
        ].includes(a.op)
      )
        affected = [a.space]
      const result = await perform(user_id, a, bytes)
      if (affected.length && !result?.proof) {
        await temporary.cleanup(affected, user_id)
        await requests.invalidate(affected)
      }
      return result
    })
  }
  async function perform(user_id, a, bytes) {
    if (['permissionAudit', 'revokeTemporary'].includes(a.op)) return temporary.audit(user_id, a)
    if (requestActions.has(a.op)) return requests.act(user_id, a)
    const { op, space, parent = null, id: key } = a
    if (op === 'team' || op === 'renameTeam') {
      const title = name(a.name)
      check(
        !['星标', '共享', '回收站', '全部'].includes(title) &&
          !(await get(
            'SELECT 1 FROM members JOIN spaces ON spaces.id=members.space WHERE user_id=$1 AND name=$2 AND ($3::text IS NULL OR space<>$3)',
            user_id,
            title,
            op === 'renameTeam' ? space : null,
          )),
        '空间名称已存在',
        409,
      )
      if (op === 'team') {
        await teams.account(user_id)
        const created = await createSpace(user_id, title, [1, 2, 3].includes(a.icon) ? a.icon : 1)
        await teams.event(created, user_id, '创建团队', title)
        return created
      }
    }
    if (op === 'profile') return await run('UPDATE users SET name=$1 WHERE id=$2', name(a.name), user_id)
    if (op === 'tag') {
      const title = name(a.name)
      check(
        !(await get('SELECT 1 FROM tags WHERE user_id=$1 AND name=$2', user_id, title)),
        '标签已存在',
        409,
      )
      return tag(user_id, title, Math.abs(Number(a.color)) % 6 || 0)
    }
    if (op === 'removeTag') {
      await run('DELETE FROM tags WHERE id=$1 AND user_id=$2', key, user_id)
      return await run('UPDATE marks SET tag=NULL WHERE tag=$1 AND user_id=$2', key, user_id)
    }
    if (orgActions.has(op)) return org.act(user_id, a)
    if (permissionOps.has(op)) return access.permissions(user_id, a)
    if (teamActions.has(op)) return teams.team(user_id, a)
    if (op === 'movePreview') return access.moves(user_id, a)
    if (op === 'move') {
      const preview = await access.moves(user_id, a)
      if (preview.some((r) => r.changes || r.links.length))
        check(JSON.stringify(preview) === JSON.stringify(a.preview), '移动将改变访问范围，请预览并确认', 409)
    }
    if (op === 'receive') {
      const doc = check(
        await get('SELECT id FROM cloud_docs WHERE share=$1 AND live', a.token),
        '分享已取消或文件不存在',
        404,
      )
      await mark(user_id, doc.id)
      await run(
        'UPDATE marks SET link=$1,visited=$2 WHERE doc=$3 AND user_id=$4',
        a.token,
        Date.now(),
        doc.id,
        user_id,
      )
      return doc.id
    }
    if (op === 'create' || op === 'upload') {
      await checkDirectory(user_id, space, parent)
      let title = name(a.name)
      const native = op === 'create' && a.template === 'blank.owd'
      check(native === blockFile(title), '请通过「新建协同文档」创建 .owd 文件', 400)
      if (native) check(/^.+\.owd$/i.test(title), '请输入文档名称', 400)
      let data = native ? blankBlock(title) : op === 'upload' ? check(bytes) : template(a.template, title)
      await checkSize(space, data?.length || 0)
      const base = title,
        ext = data ? title.match(/\.[^.]+$/)?.[0] || '' : ''
      let n = 1
      while (
        await get(
          'SELECT 1 FROM docs WHERE space=$1 AND parent IS NOT DISTINCT FROM $2 AND name=$3 AND deleted IS NULL',
          space,
          parent,
          title,
        )
      ) {
        title = base.slice(0, base.length - ext.length) + ' (' + n++ + ')' + ext
      }
      if (native && title !== base) {
        data = blankBlock(title)
        await checkSize(space, data.length)
      }
      return await insert(user_id, space, parent, title, data)
    }
    if (op === 'visit' || op === 'star' || op === 'label') {
      await readable(user_id, key)
      await mark(user_id, key)
      if (op === 'visit')
        return await run('UPDATE marks SET visited=$1 WHERE user_id=$2 AND doc=$3', Date.now(), user_id, key)
      if (op === 'star')
        return await run(
          'UPDATE marks SET star=$1 WHERE user_id=$2 AND doc=$3',
          Number(!!a.star),
          user_id,
          key,
        )
      if (a.tag !== null) check(await get('SELECT 1 FROM tags WHERE id=$1 AND user_id=$2', a.tag, user_id))
      return await run('UPDATE marks SET tag=$1 WHERE user_id=$2 AND doc=$3', a.tag, user_id, key)
    }
    const ids = a.ids || [key]
    check(Array.isArray(ids) && ids.length > 0 && ids.length <= 1000, '请选择文件', 400)
    for (const docId of ids) {
      const d = await access.item(user_id, docId)
      check(['owner', 'admin', 'editor'].includes(d.role), '没有编辑权限')
      const member = await writable(user_id, d.space)
      if (['delete', 'restore'].includes(op)) await access.subtreeGuard(user_id, d)
      if (op === 'restore' || op === 'purge') {
        check(d.deleted === d.id)
        if (op === 'purge') {
          check(member.role === 'owner', '仅空间所有者可彻底删除文件')
          check(
            !(await get(
              subtree +
                'SELECT 1 FROM branch b JOIN docs f ON f.id=b.id WHERE f.deleted IS DISTINCT FROM $1 LIMIT 1',
              d.id,
            )),
            '请先处理目录内单独删除的文件',
            409,
          )
          await access.log(user_id, d, '彻底删除', d.name)
          const gone = await all('DELETE FROM docs WHERE deleted=$1 RETURNING path', d.id)
          current.getStore().retired.push(...gone.map((r) => r.path).filter(Boolean))
        } else {
          if (d.parent)
            check(
              !(await get('SELECT 1 FROM docs WHERE id=$1 AND deleted IS NOT NULL', d.parent)),
              '请先恢复上级目录',
              409,
            )
          if (
            d.parent &&
            !(await get('SELECT 1 FROM docs WHERE id=$1 AND deleted IS NULL AND space=$2', d.parent, d.space))
          )
            await run('UPDATE docs SET parent=NULL WHERE id=$1', d.id)
          await run('UPDATE docs SET deleted=NULL WHERE deleted=$1', d.id)
        }
        continue
      }
      check(!d.deleted, '文件已在回收站中', 409)
      if (op === 'save') {
        check(bytes && !d.folder)
        check(!blockFile(d.name), '协同文档仅接受 Yjs 同步', 409)
        check(d.version === Number(a.version), '文件已更新，请下载本地修改后重新打开', 409)
        await checkSize(d.space, bytes.length - d.size)
        current.getStore().retired.push(d.path)
        await run(
          'UPDATE docs SET path=$1,size=$2,body=$3,version=version+1,changed=$4 WHERE id=$5',
          await saveBlob(bytes),
          bytes.length,
          extract(d.name, bytes).replaceAll('\u0000', ''),
          Date.now(),
          d.id,
        )
        return d.version + 1
      }
      if (op === 'share') return access.publish(user_id, d, a)
      if (op === 'rename') {
        if (a.previousName !== undefined) check(d.name === a.previousName, '文件名已变化，请刷新后重试', 409)
        if (a.version !== undefined) check(a.version === d.version, '文件已更新，请刷新后重试', 409)
        const title = name(a.name)
        if (!d.folder)
          check(
            blockFile(title) === blockFile(d.name) && (!blockFile(title) || /^.+\.owd$/i.test(title)),
            '协同文档的扩展名必须保留为 .owd',
            400,
          )
        check(
          !(await get(
            'SELECT 1 FROM docs WHERE space=$1 AND parent IS NOT DISTINCT FROM $2 AND name=$3 AND id<>$4 AND deleted IS NULL',
            d.space,
            d.parent,
            title,
            d.id,
          )),
          '名称已存在',
          409,
        )
        await run('UPDATE docs SET name=$1,changed=$2,version=version+1 WHERE id=$3', title, Date.now(), d.id)
      } else if (op === 'delete' || op === 'move') {
        const tree = `WITH RECURSIVE branch(id) AS (SELECT $1::text UNION SELECT d.id FROM docs d JOIN branch ON d.parent=branch.id WHERE d.deleted IS NULL) `
        if (op === 'delete') {
          await run(
            tree +
              'UPDATE docs SET deleted=$2,share=NULL,changed=$3,version=version+1 WHERE id IN (SELECT id FROM branch)',
            d.id,
            d.id,
            Date.now(),
          )
        } else {
          await checkDirectory(user_id, space, parent)
          check(
            !(await get(tree + 'SELECT 1 FROM branch WHERE id=$2', d.id, parent)),
            '无法移动到自身或子文件夹',
            400,
          )
          check(
            !(await get(
              'SELECT 1 FROM docs WHERE space=$1 AND parent IS NOT DISTINCT FROM $2 AND name=$3 AND id<>$4 AND deleted IS NULL',
              space,
              parent,
              d.name,
              d.id,
            )),
            '目标位置已有同名文件，请先重命名',
            409,
          )
          if (space !== d.space) {
            check(member.role === 'owner', '只有空间所有者可以跨空间移动')
            await checkSize(
              space,
              (
                await get(
                  tree +
                    'SELECT coalesce(sum(size),0)::float8 size FROM docs WHERE id IN (SELECT id FROM branch)',
                  d.id,
                )
              ).size,
            )
            await run(
              tree +
                'UPDATE docs SET space=$2,share=NULL,version=version+1 WHERE id IN (SELECT id FROM branch)',
              d.id,
              space,
            )
          }
          if (space === d.space && parent && (await access.item(user_id, parent)).limits.length)
            await run(tree + 'UPDATE docs SET share=NULL WHERE id IN (SELECT id FROM branch)', d.id)
          await access.log(
            user_id,
            d,
            '移动文件',
            d.name +
              ' · ' +
              (space !== d.space
                ? '移出团队'
                : parent
                  ? '移至 ' + (await access.item(user_id, parent)).name
                  : '移至根目录'),
          )
          if (space !== d.space && !(await membership(user_id, space)).personal)
            await teams.event(space, user_id, '移动文件', '移入团队 · ' + d.name)
          await run('UPDATE docs SET parent=$1,changed=$2 WHERE id=$3', parent, Date.now(), d.id)
        }
      } else check(false, '不支持的操作', 400)
    }
  }
  const blocks = blockStorage({
    offers: org.inbox,
    check,
    all,
    get,
    run,
    transaction,
    readable,
    userFor,
    checkSize,
    read: (row) => readFile(join(directory, row.path)),
    async replace(row, state, size, text, time) {
      current.getStore().retired.push(row.path)
      await run(
        'UPDATE docs SET path=$1,size=$2,body=$3,changed=$4,version=version+1 WHERE id=$5',
        await saveBlob(state),
        size,
        text,
        time,
        row.id,
      )
    },
  })
  // PostgreSQL excludes expired grants at read time, even between sweeps.
  let sweeping
  async function sweep() {
    if (
      !(await get(
        'SELECT 1 FROM temporary_permissions WHERE ended IS NULL AND expires<=cloud_permission_now() LIMIT 1',
      ))
    )
      return
    const changed = await transaction(async () => {
      const spaces = await temporary.expire()
      if (spaces.length) await requests.invalidate(spaces)
      return spaces.length
    })
    if (changed) blocks.changes()
  }
  await sweep()
  const timer = setInterval(() => {
    if (!sweeping)
      sweeping = sweep()
        .catch((err) => console.error('临时权限回收失败', err))
        .finally(() => {
          sweeping = undefined
        })
  }, 5000)
  timer.unref()
  return {
    state,
    file,
    userFor,
    checkDirectory,
    async sheetInfo(user, key) {
      const d = await readable(user, key)
      check(!d.folder && /\.(xlsx|xls|csv)$/i.test(d.name), '请选择电子表格', 400)
      return {
        version: d.version,
        role: d.role,
        name: d.name,
        member: (await get('SELECT name FROM users WHERE id=$1', user)).name,
      }
    },
    blocks,
    inviteOnly,
    async close() {
      clearInterval(timer)
      await sweeping
      await pool.end()
    },
    async authenticate(...args) {
      const result = await authenticate(...args)
      blocks.changes()
      return result
    },
    async action(...args) {
      const result = await action(...args)
      if (
        ![
          'visit',
          'label',
          'teamInfo',
          'shareList',
          'fileInfo',
          'requestNotices',
          'permissionAudit',
          'requestInfo',
          'accessRequests',
          'folderInfo',
          'inspectDoc',
          'inspectMember',
          'movePreview',
        ].includes(args[1].op)
      )
        blocks.changes()
      return result
    },
  }
}
