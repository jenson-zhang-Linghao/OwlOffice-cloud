import { randomUUID, createHash } from 'node:crypto'

// The column default preserves existing teams. New teams choose internal at creation.
export const accessSchema = `
  ALTER TABLE spaces ADD COLUMN IF NOT EXISTS policy text NOT NULL DEFAULT 'editors';
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS limited boolean NOT NULL DEFAULT false;
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS share_by text REFERENCES users;
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS shared_at bigint;
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS share_expires bigint;
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS share_id text;
  UPDATE docs SET share_id=gen_random_uuid()::text WHERE share IS NOT NULL AND share_id IS NULL;
  CREATE TABLE IF NOT EXISTS folder_rules(
    folder text REFERENCES docs ON DELETE CASCADE, user_id text REFERENCES users,
    level text NOT NULL CHECK(level IN ('editor','viewer')), PRIMARY KEY(folder,user_id));
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='folder_rules'::regclass AND conname='folder_person_level') THEN
      ALTER TABLE folder_rules DROP CONSTRAINT IF EXISTS folder_rules_level_check,
        ADD CONSTRAINT folder_person_level CHECK(level IN ('editor','viewer','deny'));
    END IF;
  END $$;
  CREATE TABLE IF NOT EXISTS folder_unit_rules(
    folder text REFERENCES docs ON DELETE CASCADE, unit text REFERENCES team_units,
    level text NOT NULL CHECK(level IN ('editor','viewer')),
    descendants boolean NOT NULL DEFAULT false, PRIMARY KEY(folder,unit));
  CREATE INDEX IF NOT EXISTS folder_unit_lookup ON folder_unit_rules(unit);
  CREATE OR REPLACE FUNCTION cloud_unit_path(item text) RETURNS text
    LANGUAGE sql STABLE AS $$
      WITH RECURSIVE ancestors AS (
        SELECT id,parent,name,0 depth FROM team_units WHERE id=item
        UNION ALL SELECT t.id,t.parent,t.name,a.depth+1 FROM team_units t JOIN ancestors a ON a.parent=t.id
      )
      SELECT string_agg(name,' / ' ORDER BY depth DESC) FROM ancestors
    $$;
  CREATE OR REPLACE FUNCTION cloud_folder_path(item text) RETURNS text
    LANGUAGE sql STABLE AS $$
      WITH RECURSIVE ancestors AS (
        SELECT id,parent,name,0 depth FROM docs WHERE id=item
        UNION ALL SELECT d.id,d.parent,d.name,a.depth+1 FROM docs d JOIN ancestors a ON a.parent=d.id
      )
      SELECT string_agg(name,' / ' ORDER BY depth DESC) FROM ancestors
    $$;
  -- Resolve each restricted directory separately. The caller intersects those levels.
  CREATE OR REPLACE FUNCTION cloud_grants(uid text,limits text[]) RETURNS TABLE(fid text,level text,source text)
    LANGUAGE sql STABLE AS $$
      WITH RECURSIVE depts(id,direct) AS (
        SELECT department,true FROM members WHERE user_id=uid AND department IS NOT NULL
        UNION ALL SELECT t.parent,false FROM depts a JOIN team_units t ON t.id=a.id WHERE t.parent IS NOT NULL
      ), timed AS (
        SELECT * FROM cloud_temporary WHERE target=ANY(limits) AND (kind<>'person' OR subject=uid)
      ), unit_acl AS (
        SELECT folder,unit,level,descendants,NULL::bigint expires FROM folder_unit_rules r WHERE folder=ANY(limits)
          AND NOT EXISTS(SELECT 1 FROM timed a WHERE a.target=r.folder AND a.subject=r.unit AND a.kind<>'person')
        UNION ALL SELECT target,subject,level,descendants,expires FROM timed WHERE kind<>'person'
      ), matching AS (
        SELECT r.folder,r.level,t.kind,t.id,r.expires FROM unit_acl r
          JOIN team_units t ON r.unit=t.id JOIN docs d ON d.id=r.folder AND d.space=t.space
          WHERE r.folder=ANY(limits) AND (
            (t.kind='dept' AND EXISTS (SELECT 1 FROM depts a WHERE a.id=r.unit AND (a.direct OR r.descendants)))
            OR (t.kind='group' AND EXISTS (SELECT 1 FROM group_members g WHERE g.unit=r.unit AND g.user_id=uid)))
      )
      SELECT f.id,coalesce(a.level,p.level,CASE WHEN bool_or(m.level='editor') THEN 'editor'
        WHEN count(m.id)>0 THEN 'viewer' END),
        CASE WHEN a.level IS NOT NULL THEN '临时个人授权（至 '||to_char(to_timestamp(a.expires/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')||' UTC）' WHEN p.level='deny' THEN '个人禁止' WHEN p.level IS NOT NULL THEN '个人授权'
          ELSE coalesce(string_agg((CASE WHEN m.expires IS NOT NULL THEN '临时（至 '||to_char(to_timestamp(m.expires/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')||' UTC）' ELSE '' END)||(CASE WHEN m.kind='dept' THEN '部门「' ELSE '成员组「' END)
            ||cloud_unit_path(m.id)||'」'||CASE WHEN m.level='editor' THEN '可编辑' ELSE '只读' END,
            '、' ORDER BY m.id),'未授权') END
      FROM unnest(limits) f(id)
      LEFT JOIN folder_rules p ON p.folder=f.id AND p.user_id=uid
      LEFT JOIN timed a ON a.kind='person' AND a.target=f.id
      LEFT JOIN matching m ON m.folder=f.id
      GROUP BY f.id,p.level,a.level,a.expires
    $$;
  CREATE OR REPLACE FUNCTION cloud_limits(item text) RETURNS text[]
    LANGUAGE sql STABLE AS $$
      WITH RECURSIVE ancestry(id,parent,limited,depth) AS (
        SELECT id,parent,limited,0 FROM docs WHERE id=item
        UNION ALL SELECT d.id,d.parent,d.limited,a.depth+1 FROM docs d JOIN ancestry a ON a.parent=d.id
      )
      SELECT coalesce(array_agg(id ORDER BY depth DESC) FILTER(WHERE limited),'{}') FROM ancestry
    $$;
  CREATE OR REPLACE FUNCTION cloud_role(base text,uid text,limits text[]) RETURNS text
    LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN base IN ('owner','admin') THEN base
        WHEN base IN ('editor','viewer') THEN
          CASE WHEN cardinality(limits)=0 THEN base ELSE
            (SELECT CASE WHEN count(level)<>cardinality(limits) OR bool_or(level='deny') THEN NULL
                 WHEN base='viewer' OR bool_or(level='viewer') THEN 'viewer' ELSE 'editor' END
              FROM cloud_grants(uid,limits))
          END END
    $$;
  CREATE OR REPLACE FUNCTION cloud_publish(policy text,role_name text) RETURNS boolean
    LANGUAGE sql IMMUTABLE AS $$
      SELECT coalesce((policy IN ('managers','editors') AND role_name IN ('admin','owner'))
          OR (policy='editors' AND role_name='editor'),false)
    $$;
  CREATE OR REPLACE FUNCTION cloud_effective(base text,uid text,limits text[],archived bigint) RETURNS text
    LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN archived IS NULL THEN cloud_role(base,uid,limits)
        WHEN cloud_role(base,uid,limits) IS NOT NULL THEN 'viewer' END
    $$;
  CREATE OR REPLACE VIEW cloud_docs AS
    SELECT d.id,d.name,d.parent,d.space,d.creator,d.version,d.size,d.path,d.deleted,d.seq,d.changed,
      d.limited,d.share,d.share_id,d.share_by,d.shared_at,d.share_expires,s.policy,s.personal,p.limits,
      (s.archived IS NULL AND d.share IS NOT NULL AND d.deleted IS NULL AND cardinality(p.limits)=0
        AND (d.share_expires IS NULL OR d.share_expires>extract(epoch from statement_timestamp())*1000)
        AND (cloud_publish(s.policy,issuer.role) OR (s.policy='editors' AND d.share_by IS NULL))) AS live,s.archived
    FROM docs d JOIN spaces s ON s.id=d.space
    LEFT JOIN members issuer ON issuer.space=d.space AND issuer.user_id=d.share_by
    CROSS JOIN LATERAL (SELECT cloud_limits(d.id) AS limits OFFSET 0) p;
`
export const subtree = `WITH RECURSIVE branch(id) AS (SELECT $1::text UNION SELECT d.id FROM docs d JOIN branch b ON d.parent=b.id) `
const managers = ['owner', 'admin']
const policies = { internal: '仅团队内', managers: '仅管理人员可对外分享', editors: '编辑者也可对外分享' }
export const permissionOps = new Set([
  'fileInfo',
  'setFile',
  'folderInfo',
  'setFolder',
  'shareList',
  'policyPreview',
  'setPolicy',
  'revokeShares',
  'inspectDoc',
  'inspectMember',
])
export function accessService({ check, all, get, run, membership, teams, token, temporary }) {
  const log = (user, d, kind, detail) => (d.personal ? undefined : teams.event(d.space, user, kind, detail))
  async function item(user, key) {
    return check(
      await get(
        `SELECT d.*,d.path IS NULL folder,m.role base,cloud_effective(m.role,$2,d.limits,d.archived) role,
      d.archived IS NULL AND cloud_publish(d.policy,m.role) AND cardinality(d.limits)=0 publish,
      EXISTS(SELECT 1 FROM marks WHERE user_id=$2 AND doc=d.id AND link=d.share AND d.live) received
      FROM cloud_docs d LEFT JOIN members m ON m.space=d.space AND m.user_id=$2 WHERE d.id=$1`,
        key,
        user,
      ),
      '文件不存在',
      404,
    )
  }
  async function publish(user, d, a) {
    check(!d.folder && d.publish, '当前团队策略或访问权限不允许对外分享')
    if (a.handle !== undefined)
      check(a.handle === (d.live ? d.share_id : null), '链接已变化，请刷新后重试', 409)
    if (a.enabled && d.live) return d.share
    if (!a.enabled) {
      await run('UPDATE docs SET share=NULL WHERE id=$1', d.id)
      await log(user, d, '撤销分享', d.name)
      return null
    }
    const days = a.days ?? 7
    check([0, 1, 7, 30].includes(days), '有效期无效', 400)
    const key = token()
    await run(
      `UPDATE docs SET share=$2,share_by=$3,shared_at=$4,share_expires=$5,share_id=$6 WHERE id=$1`,
      d.id,
      key,
      user,
      Date.now(),
      days ? Date.now() + days * 86400000 : null,
      randomUUID(),
    )
    await log(user, d, '创建分享', d.name + ' · ' + (days ? days + ' 天' : '长期有效'))
    return key
  }
  async function subtreeGuard(user, d) {
    if (managers.includes(d.base) || !d.folder) return
    const blocked = await get(
      subtree +
        `SELECT 1 FROM branch JOIN docs f ON f.id=branch.id
      WHERE f.deleted IS NOT DISTINCT FROM $4 AND cloud_role($2,$3,cloud_limits(f.id)) IS DISTINCT FROM 'editor' LIMIT 1`,
      d.id,
      d.base,
      user,
      d.deleted,
    )
    check(!blocked, '目录包含你无权编辑的内容，无法整体操作')
  }
  async function moves(user, a) {
    const ids = a.ids || [a.id]
    check(Array.isArray(ids) && ids.length && ids.length <= 1000 && new Set(ids).size === ids.length)
    const dest = a.parent ? await item(user, a.parent) : null
    check(
      !dest ||
        (!dest.deleted &&
          dest.folder &&
          dest.space === a.space &&
          ['owner', 'admin', 'editor'].includes(dest.role)),
      '目标目录不可写',
    )
    const target = await membership(user, a.space)
    check(['owner', 'admin', 'editor'].includes(target?.role), '目标空间不可写')
    check(!target.archived, '团队已归档，仅可查看', 409)
    const incoming = dest?.limits || []
    const result = []
    for (const id of ids) {
      const d = await item(user, id)
      check(!d.deleted && ['owner', 'admin', 'editor'].includes(d.role))
      await subtreeGuard(user, d)
      const cross = d.space !== a.space
      check(!cross || d.base === 'owner', '只有空间所有者可以跨空间移动')
      const old = d.limits.filter((k) => k !== id)
      const branch = await all(
        subtree +
          `SELECT f.id,f.limited,f.deleted,f.share_id,f.live FROM branch b JOIN cloud_docs f ON f.id=b.id`,
        id,
      )
      check(
        !branch.some((f) => f.id === a.parent || (f.id !== id && ids.includes(f.id))),
        '不能选择自身、下级或重复的目录',
        400,
      )
      check(!cross || !branch.some((f) => f.limited), '跨空间前请先处理子树中的独立权限', 409)
      const changes = cross || old.join() !== incoming.join()
      if (changes) {
        check(!branch.some((f) => f.deleted), '请先处理此目录中已单独删除的项目', 409)
        check(
          managers.includes(d.base) || old.every((k) => incoming.includes(k)),
          '仅管理人员可将文件移出受限范围',
        )
      }
      const links = branch
        .filter((f) => f.live && (cross || incoming.length))
        .map((f) => f.share_id)
        .sort()
      const people = changes
        ? await all(
            `SELECT u.id,u.name,
        cloud_role(m.role,u.id,$3) before_role,cloud_role(n.role,u.id,$4) after_role
        FROM users u LEFT JOIN members m ON m.space=$1 AND m.user_id=u.id
        LEFT JOIN members n ON n.space=$2 AND n.user_id=u.id
        WHERE m.role IS NOT NULL OR n.role IS NOT NULL ORDER BY u.id`,
            d.space,
            a.space,
            d.limits,
            d.limited ? [...incoming, id] : incoming,
          )
        : []
      const changed = people.filter((p) => p.before_role !== p.after_role)
      result.push({
        id,
        name: d.name,
        cross,
        changes,
        links,
        changed,
        items: branch.length,
        from: d.parent,
        to: a.parent || null,
        space: a.space,
      })
    }
    return result
  }
  async function permissions(user, a) {
    const { op, space, id } = a
    const self = await membership(user, space)
    check(self && !self.personal)
    check(
      !self.archived || ['inspectDoc', 'inspectMember', 'shareList'].includes(op),
      '团队已归档，仅可查看',
      409,
    )
    const manage = managers.includes(self.role)
    const event = (kind, detail) => teams.event(space, user, kind, detail)
    const settings = await get('SELECT policy FROM spaces WHERE id=$1', space)
    if (op === 'inspectMember') {
      check(manage || id === user)
      const m = check(await membership(id, space))
      return all(
        `SELECT d.id,d.name,d.path IS NULL folder,d.parent,
        cloud_effective($2,$3,d.limits,d.archived) role,ARRAY(SELECT name FROM docs WHERE id=ANY(d.limits) ORDER BY array_position(d.limits,id)) rules,
        CASE WHEN $2 IN ('editor','viewer') THEN ARRAY(SELECT source FROM cloud_grants($3,d.limits) ORDER BY array_position(d.limits,fid)) END sources,
        EXISTS(SELECT 1 FROM marks WHERE doc=d.id AND user_id=$3 AND link=d.share AND d.live) received
        FROM cloud_docs d WHERE d.space=$1 AND d.deleted IS NULL AND cloud_role($2,$3,d.limits) IS NOT NULL ORDER BY d.name,d.id`,
        space,
        m.role,
        id,
      )
    }
    if (['inspectDoc', 'folderInfo', 'setFolder', 'fileInfo', 'setFile'].includes(op)) {
      const d = await item(user, id)
      check(d.space === space && !d.deleted && d.role)
      const rules = await all(
        'SELECT id,name FROM docs WHERE id=ANY($1) ORDER BY array_position($1,id)',
        d.limits,
      )
      if (op === 'inspectDoc') {
        const people = await all(
          `SELECT u.id,u.name,m.role base,cloud_effective(m.role,u.id,$3,d.archived) role,
          CASE WHEN m.role IN ('editor','viewer') THEN
            (SELECT array_agg(folder.name||' · '||g.source ORDER BY array_position($3,g.fid))
              FROM cloud_grants(u.id,$3) g JOIN docs folder ON folder.id=g.fid) END sources,
          CASE WHEN m.role IN ('editor','viewer') THEN
            (SELECT folder.name FROM cloud_grants(u.id,$3) g JOIN docs folder ON folder.id=g.fid
              WHERE g.level IS NULL OR g.level='deny' OR (g.level='viewer' AND m.role='editor')
              ORDER BY (g.level IS NULL OR g.level='deny') DESC,array_position($3,g.fid) LIMIT 1) END reason,
          (mk.link=d.share AND d.live) IS TRUE received FROM users u JOIN cloud_docs d ON d.id=$1
          LEFT JOIN members m ON m.space=d.space AND m.user_id=u.id
          LEFT JOIN marks mk ON mk.doc=d.id AND mk.user_id=u.id
          WHERE ($4 OR u.id=$2) AND (m.role IS NOT NULL OR (mk.link=d.share AND d.live)) ORDER BY u.name`,
          id,
          user,
          d.limits,
          manage,
        )
        return { people, rules, live: d.live, manage, archived: !!self.archived }
      }
      check(manage && d.folder === ['folderInfo', 'setFolder'].includes(op))
      const people = await all(
        `SELECT u.id,u.name,m.role base,cloud_role(m.role,u.id,array_remove($2::text[],$1)) inherited,r.level,m.department,
        ARRAY(SELECT unit FROM group_members gm WHERE gm.space=m.space AND gm.user_id=u.id ORDER BY unit) groups
        FROM members m JOIN users u ON u.id=m.user_id LEFT JOIN folder_rules r ON r.user_id=u.id AND r.folder=$1
        WHERE m.space=$3 ORDER BY u.name,u.id`,
        id,
        d.limits,
        space,
      )
      const links = await all(
        subtree +
          `SELECT d.name,d.share_id id FROM branch b JOIN cloud_docs d ON d.id=b.id WHERE d.live ORDER BY d.share_id`,
        id,
      )
      const units = await all(
        `SELECT t.id,t.kind,t.parent,cloud_unit_path(t.id) name,r.level,coalesce(r.descendants,false) descendants
        FROM team_units t LEFT JOIN folder_unit_rules r ON r.unit=t.id AND r.folder=$1
        WHERE t.space=$2 ORDER BY name,t.id`,
        id,
        space,
      )
      const active = await temporary.current(id)
      const bySubject = new Map(active.map((r) => [r.kind + ':' + r.subject, r]))
      for (const p of people) p.temporary = bySubject.get('person:' + p.id)
      for (const u of units) u.temporary = bySubject.get(u.kind + ':' + u.id)
      const scope = createHash('sha256')
        .update(JSON.stringify([id, d.parent, d.limited, people, units, rules]))
        .digest('hex')
      if (op === 'folderInfo' || op === 'fileInfo')
        return { people, units, rules, limited: d.limited, version: d.version, links, scope }
      await teams.account(user)
      check(typeof a.limited === 'boolean' && Array.isArray(a.entries), '权限设置无效', 400)
      check(d.version === a.version, '文件或目录已更新，请重新打开', 409)
      const existing = units.some((u) => u.level)
      check(!existing || Array.isArray(a.units), '已设置组织权限，请刷新页面', 409)
      const org = a.units === undefined ? [] : a.units
      check(Array.isArray(org), '组织授权格式无效', 400)
      if (
        !d.folder ||
        active.length ||
        existing ||
        org.length ||
        a.scope !== undefined ||
        a.entries.some((e) => e?.hours || e?.keep)
      )
        check(a.scope === scope, '成员、组织或上级权限已变化，请重新打开', 409)
      if (a.limited && links.length)
        check(
          JSON.stringify(a.revoke) === JSON.stringify(links.map((l) => l.id)),
          '外链已变化，请重新确认',
          409,
        )

      const next = [],
        keep = []
      // Temporary entries replace only the displayed rule, not its standing fallback.
      function timed(subject, entry, kind) {
        const hours = temporary.duration(entry.hours)
        if (entry.keep !== undefined) {
          const old = subject.temporary
          check(
            !hours &&
              old &&
              entry.keep === old.id &&
              old.level === entry.level &&
              old.descendants === !!entry.descendants,
            '临时权限已变化，请刷新',
            409,
          )
          keep.push(old.id)
          return true
        }
        if (hours) next.push({ kind, rule: entry })
        return !!hours
      }
      const personal = new Map(),
        organization = new Map()
      if (a.limited) {
        const allowed = new Map(people.map((p) => [p.id, p]))
        for (const e of a.entries) {
          const p = allowed.get(e?.id)
          check(
            p &&
              ((!e.hours &&
                ((p.level === e.level && !!p.level) || (p.temporary && e.keep === p.temporary.id))) ||
                (['editor', 'viewer'].includes(p.base) &&
                  (e.level === 'deny' ||
                    (p.inherited &&
                      (e.level === 'viewer' || (e.level === 'editor' && p.inherited === 'editor')))))),
            '不能超过上级或团队权限',
            400,
          )
          allowed.delete(e.id)
          check(!e.descendants, '个人授权不支持下级部门', 400)
          if (timed(p, e, 'person')) {
            if (p.level) personal.set(e.id, p.level)
          } else personal.set(e.id, e.level)
        }
        const available = new Map(units.map((u) => [u.id, u]))
        for (const e of org) {
          const u = available.get(e?.id)
          check(
            u &&
              ['editor', 'viewer'].includes(e.level) &&
              (e.descendants === undefined || typeof e.descendants === 'boolean') &&
              (!e.descendants || u.kind === 'dept'),
            '部门或成员组授权无效',
            400,
          )
          available.delete(e.id)
          const rule = timed(u, e, u.kind) ? u : e
          if (rule.level)
            organization.set(e.id, { id: e.id, level: rule.level, descendants: !!rule.descendants })
        }
      }
      await temporary.replace(user, space, id, next, keep)
      await run('DELETE FROM folder_rules WHERE folder=$1', id)
      await run('DELETE FROM folder_unit_rules WHERE folder=$1', id)
      if (a.limited) {
        if (personal.size)
          await run(
            `INSERT INTO folder_rules(folder,user_id,level)
          SELECT $1,key,value FROM jsonb_each_text($2::jsonb)`,
            id,
            JSON.stringify(Object.fromEntries(personal)),
          )
        if (organization.size)
          await run(
            `INSERT INTO folder_unit_rules(folder,unit,level,descendants)
          SELECT $1,id,level,descendants FROM jsonb_to_recordset($2::jsonb) AS x(id text,level text,descendants boolean)`,
            id,
            JSON.stringify([...organization.values()]),
          )
        await run(subtree + 'UPDATE docs SET share=NULL WHERE id IN (SELECT id FROM branch)', id)
      }
      await run(
        'UPDATE docs SET limited=$1,version=version+CASE WHEN path IS NULL THEN 1 ELSE 0 END WHERE id=$2',
        a.limited,
        id,
      )
      const describe = (level, sub = false) =>
        (level === 'editor'
          ? '可编辑'
          : level === 'viewer'
            ? '只读'
            : level === 'deny'
              ? '禁止访问'
              : '未单独授权') + (sub ? '（含下级）' : '')
      const changes = []
      for (const u of units) {
        const next = organization.get(u.id)
        const before = describe(u.level, u.descendants),
          after = describe(next?.level, next?.descendants)
        if (before !== after)
          changes.push(
            (u.kind === 'dept' ? '部门' : '成员组') + '「' + u.name + '」' + before + ' → ' + after,
          )
      }
      for (const p of people) {
        const before = describe(p.level),
          after = describe(personal.get(p.id))
        if (before !== after) changes.push(p.name + '（' + p.id.slice(0, 8) + '）' + before + ' → ' + after)
      }
      await event(
        d.folder ? '文件夹权限' : '文件权限',
        (await get('SELECT cloud_folder_path($1) path', id)).path +
          ' · ' +
          (a.limited ? '限制访问，撤销 ' + links.length + ' 条外链' : '恢复继承') +
          (changes.length ? ' · ' + changes.join('、') : ''),
      )
      return
    }
    check(manage)
    if (op === 'shareList') {
      return all(
        `SELECT d.id,d.share_id handle,d.name,u.name issuer,d.shared_at::float8,d.share_expires::float8,d.live,
        (SELECT count(*)::int FROM marks WHERE doc=d.id AND link=d.share) recipients
        FROM cloud_docs d LEFT JOIN users u ON u.id=d.share_by
        WHERE d.space=$1 AND d.share IS NOT NULL ORDER BY d.shared_at DESC NULLS LAST`,
        space,
      )
    }
    await teams.account(user)
    if (op === 'revokeShares') {
      check(Array.isArray(a.handles) && a.handles.length > 0)
      const rows = await all(
        'UPDATE docs SET share=NULL WHERE space=$1 AND share_id=ANY($2) AND share IS NOT NULL RETURNING name',
        space,
        a.handles,
      )
      check(rows.length === a.handles.length, '分享已变化，请刷新后重试', 409)
      return event('撤销分享', rows.map((r) => r.name).join('、'))
    }
    check(self.role === 'owner' && Object.hasOwn(policies, a.policy))
    const affected = await all(
      `SELECT d.share_id id,d.name FROM docs d LEFT JOIN members m ON m.space=d.space AND m.user_id=d.share_by
      WHERE d.space=$1 AND d.share IS NOT NULL AND NOT (cloud_publish($2,m.role) OR ($2='editors' AND d.share_by IS NULL)) ORDER BY d.share_id`,
      space,
      a.policy,
    )
    if (op === 'policyPreview') return affected
    check(
      a.expected === settings.policy &&
        JSON.stringify(a.revoke) === JSON.stringify(affected.map((l) => l.id)),
      '请重新预览策略变更',
      409,
    )
    await run('UPDATE spaces SET policy=$1 WHERE id=$2', a.policy, space)
    await run(
      'UPDATE docs SET share=NULL WHERE space=$1 AND share_id=ANY($2)',
      space,
      affected.map((l) => l.id),
    )
    return event(
      '分享策略',
      policies[settings.policy] + ' → ' + policies[a.policy] + ' · 撤销 ' + affected.length + ' 条外链',
    )
  }
  return { item, permissions, publish, subtreeGuard, moves, log }
}
