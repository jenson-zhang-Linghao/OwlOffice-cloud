import { roleNames } from './teams.mjs'
import formats from '../shared/formats.json' with { type: 'json' }
import { defineRoutes, definePage, defineApp } from '@linghao-ai/mdui'
import { createMiddleware } from '@linghao-ai/mdui/server'
import { randomBytes, createHash } from 'node:crypto'

const contextKey = process.env.MDUI_VIEW_KEY || randomBytes(32).toString('base64')
const manifest = defineRoutes({ '/': { title: '首页' }, '/documents': { title: '云文档' } })
const change = (state, message) => ({ state, message })
export async function cloudUI(store, user, session) {
  let data = await store.state(user)
  const page = definePage({
    path: '/documents',
    title: '云文档',
    initialState: () => ({ scope: 'all', query: '', offset: 0 }),
    onOpen: (state) => change(state, '打开云文档'),
    onBack: (state) => change(state, '返回'),
    render(state, { Page, Row, Button, Text, Form, Field, Action, Section }) {
      const { scope, query, offset } = state
      const matches = data.docs
        .filter(
          (d) =>
            (scope === 'trash'
              ? d.deleted
              : !d.deleted &&
                (scope === 'all' ||
                  (scope === 'star' && d.star) ||
                  (scope === 'shared' && d.shared) ||
                  d.space === scope)) &&
            [d.name, d.author].some((t) => t.toLowerCase().includes(query.toLowerCase())),
        )
        .sort((a, b) => b.changed - a.changed || b.seq - a.seq)
      const dest = ['all', 'star', 'shared'].includes(scope)
        ? data.spaces[0]
        : data.spaces.find((s) => s.id === scope)
      function filter(label, scope) {
        return Button(label, () => change({ scope, query: '', offset: 0 }, label), { id: 'scope-' + scope })
      }
      const fingerprint = (preview) => createHash('sha256').update(JSON.stringify(preview)).digest('hex')
      async function mutate(args, message, next = state) {
        if (args.op === 'move') {
          const preview = await store.action(user, { ...args, op: 'movePreview' }, undefined, session)
          const [impact] = preview
          if (state.pendingMove) {
            if (state.pendingMove.proof !== fingerprint(preview))
              return change(back, '权限已变化，请重新选择移动位置。')
          } else if (impact.changes || impact.links.length) {
            if (impact.changed.length > 20)
              return change(state, '受影响成员超过 20 人，请在工作台预览并确认移动。')
            const summary = [
              '移动将改变访问范围',
              impact.name + ' · ' + impact.items + ' 项，撤销 ' + impact.links.length + ' 条外链',
              ...impact.changed.map(
                (p) =>
                  p.name +
                  ' · ' +
                  (roleNames[p.before_role] || '无权限') +
                  ' → ' +
                  (roleNames[p.after_role] || '无权限'),
              ),
              '是否确认移动？',
            ].join('\n')
            return change(
              {
                ...state,
                pendingMove: { parent: args.parent, message, proof: fingerprint(preview), summary },
              },
              summary,
            )
          }
          args = { ...args, preview }
        }
        await store.action(user, args, undefined, session)
        data = await store.state(user)
        return change(next, message)
      }
      const team = dest && dest.personal === 0 ? dest : null
      function teamButton(label, tab, describe) {
        return Button(
          label,
          async () => {
            const info = await store.action(
              user,
              { op: 'teamInfo', space: team.id, tab, filter: tab === 'invites' ? 'pending' : '' },
              undefined,
              session,
            )
            return change(
              state,
              team.name +
                ' · ' +
                label +
                '\n' +
                describe(info) +
                (info.more ? '\n更多内容请打开团队管理。' : ''),
            )
          },
          { id: 'team-' + tab },
        )
      }
      const back = { scope, query, offset }
      if (state.manage) {
        const doc = matches.find((d) => d.id === state.manage)
        const cancel = Button('返回列表', () => change(back, '已返回'))
        if (!doc) return Page({ title: '文件已变化', children: [cancel] })
        if (state.pendingMove) {
          const { parent, message, summary } = state.pendingMove
          return Page({
            title: '确认移动',
            children: [
              Text(summary),
              cancel,
              Button('确认移动', () =>
                mutate({ op: 'move', id: doc.id, space: doc.space, parent }, message, back),
              ),
            ],
          })
        }
        const editable = ['owner', 'admin', 'editor'].includes(doc.role)
        const suffix = doc.size === null ? '' : doc.name.match(/\.[^.]+$/)?.[0] || ''
        return Page({
          title: '管理文件',
          children: [
            Text(doc.name),
            cancel,
            ...(data.spaces.some((s) => s.id === doc.space && !s.personal)
              ? [
                  Button('权限检查', async () => {
                    const info = await store.action(
                      user,
                      { op: 'inspectDoc', space: doc.space, id: doc.id },
                      undefined,
                      session,
                    )
                    return change(
                      state,
                      [
                        doc.name,
                        info.rules.length
                          ? '受限路径 · ' + info.rules.map((r) => r.name).join(' / ')
                          : '继承团队权限',
                        info.live ? '外链有效，持有者登录后可阅读和下载。' : '没有有效外链。',
                        ...info.people
                          .slice(0, 20)
                          .map(
                            (p) =>
                              p.name +
                              ' · ' +
                              (roleNames[p.role] || (p.received ? '外链只读' : '无权限')) +
                              (p.sources?.length ? ' · ' + p.sources.join(' / ') : ''),
                          ),
                        ...(info.people.length > 20 ? ['请在工作台查看完整名单。'] : []),
                      ].join('\n'),
                    )
                  }),
                ]
              : []),
            Section({
              title: '个人标签',
              children: [
                ...data.tags.map((t) =>
                  Button(
                    '标记为' + t.name,
                    () => mutate({ op: 'label', id: doc.id, tag: t.id }, '已标记为' + t.name, back),
                    { id: 'label-' + t.id },
                  ),
                ),
                ...(doc.tag
                  ? [
                      Button('移除标签', () =>
                        mutate({ op: 'label', id: doc.id, tag: null }, '已移除标签', back),
                      ),
                    ]
                  : []),
              ],
            }),
            ...(editable
              ? [
                  Form({
                    name: 'rename',
                    children: [
                      Field({
                        type: 'text',
                        name: 'newname',
                        label: '新名称',
                        required: true,
                        value: state.newname || '',
                        onChange: (newname) => change({ ...state, newname }, '已填写'),
                      }),
                      Action({
                        name: 'rename',
                        label: '重命名',
                        submit: true,
                        onExecute: () => {
                          const next = state.newname.trim()
                          if (!next) throw Error('请输入新名称')
                          const name = next.toLowerCase().endsWith(suffix.toLowerCase())
                            ? next
                            : next + suffix
                          return mutate(
                            { op: 'rename', id: doc.id, name, version: state.version },
                            '已重命名为' + name,
                            back,
                          )
                        },
                      }),
                    ],
                  }),
                  Section({
                    title: '移动到当前空间',
                    children: [
                      ...(doc.parent
                        ? [
                            Button('根目录', () =>
                              mutate(
                                { op: 'move', id: doc.id, space: doc.space, parent: null },
                                '已移至根目录',
                                back,
                              ),
                            ),
                          ]
                        : []),
                      ...data.docs
                        .filter(
                          (f) =>
                            f.space === doc.space &&
                            ['owner', 'admin', 'editor'].includes(f.role) &&
                            !f.deleted &&
                            f.size === null &&
                            f.id !== doc.id &&
                            f.id !== doc.parent,
                        )
                        .map((f) =>
                          Button(
                            '移至' + f.name,
                            () =>
                              mutate(
                                { op: 'move', id: doc.id, space: doc.space, parent: f.id },
                                '已移至' + f.name,
                                back,
                              ),
                            { id: 'move-' + f.id },
                          ),
                        ),
                    ],
                  }),
                ]
              : []),
          ],
        })
      }
      return Page({
        title: '云文档',
        children: [
          Row({
            children: [
              filter('全部', 'all'),
              filter('星标', 'star'),
              filter('共享', 'shared'),
              filter('回收站', 'trash'),
              ...data.spaces.map((s) => filter(s.name, s.id)),
            ],
          }),
          ...(team
            ? [
                Row({
                  children: [
                    teamButton('团队成员', 'members', (info) =>
                      info.rows.map((r) => r.name + ' · ' + roleNames[r.role]).join('\n'),
                    ),
                    teamButton(
                      '我的权限',
                      'settings',
                      (info) =>
                        roleNames[info.role] +
                        (team.archived ? ' · 团队已归档，仅可阅读和下载。原权限如下' : '') +
                        ' · ' +
                        {
                          owner: '管理全部成员、团队资料和文档，可转让所有权',
                          admin: '管理普通成员、邀请、团队资料和文档',
                          editor: '查看、下载、编辑和整理文档，受文件和文件夹权限及分享策略限制',
                          viewer: '仅可查看和下载文档',
                        }[info.role],
                    ),
                    ...(['admin', 'owner'].includes(team.role)
                      ? [
                          Button('空间用量', async () => {
                            const r = await store.action(
                              user,
                              { op: 'usage', space: team.id },
                              undefined,
                              session,
                            )
                            return change(
                              state,
                              team.name +
                                ' · ' +
                                r.files +
                                ' 份文件，' +
                                r.folders +
                                ' 个文件夹，已用 ' +
                                (r.used / 1048576).toFixed(2) +
                                ' MB，包含回收站 ' +
                                (r.trash / 1048576).toFixed(2) +
                                ' MB。',
                            )
                          }),
                          teamButton(
                            '待处理邀请',
                            'invites',
                            (info) =>
                              info.rows
                                .map(
                                  (r) =>
                                    (r.issuer || '历史邀请') +
                                    ' · ' +
                                    roleNames[r.role] +
                                    ' · ' +
                                    new Date(r.expires).toLocaleString('zh-CN') +
                                    ' 到期',
                                )
                                .join('\n') || '暂无待处理邀请',
                          ),
                          teamButton(
                            '操作记录',
                            'logs',
                            (info) =>
                              info.rows
                                .map(
                                  (r) =>
                                    new Date(r.created).toLocaleDateString('zh-CN') +
                                    ' · ' +
                                    r.name +
                                    ' · ' +
                                    r.kind,
                                )
                                .join('\n') || '暂无记录',
                          ),
                        ]
                      : []),
                  ],
                }),
              ]
            : []),
          Form({
            name: 'search',
            children: [
              Field({
                type: 'text',
                name: 'query',
                label: '文件名或创建者',
                value: query,
                onChange: (q) => change({ ...state, query: q.trim(), offset: 0 }, '已筛选'),
              }),
              Action({
                name: 'search',
                label: '搜索',
                submit: true,
                onExecute: () => change(state, '搜索完成'),
              }),
            ],
          }),
          ...(!dest || dest.archived || dest.role === 'viewer'
            ? []
            : [
                Form({
                  name: 'create',
                  children: [
                    Text('新建位置：' + dest.name),
                    Field({
                      type: 'text',
                      name: 'title',
                      label: '名称',
                      required: true,
                      value: state.title || '',
                      onChange: (title) => change({ ...state, title }, '已填写'),
                    }),
                    ...Object.entries(formats)
                      .map(([kind, title]) => [
                        kind,
                        { docx: '文档', xlsx: '表格', pptx: '演示', xmind: '脑图' }[kind] || title,
                        kind === 'folder' ? '' : '.' + kind,
                      ])
                      .map(([kind, label, suffix]) =>
                        Action({
                          name: 'create' + kind,
                          label: '新建' + label,
                          submit: true,
                          onExecute: () => {
                            const title = state.title.trim()
                            if (!title) throw Error('请输入名称')
                            return mutate(
                              {
                                op: 'create',
                                space: dest.id,
                                name: title.toLowerCase().endsWith(suffix) ? title : title + suffix,
                                template: suffix ? 'blank' + suffix : 'folder',
                              },
                              '已新建' + label + '「' + title + '」',
                              { scope: dest.id, query: '', offset: 0 },
                            )
                          },
                        }),
                      ),
                  ],
                }),
              ]),
          Section({
            title: '共 ' + matches.length + ' 项',
            children: matches.slice(offset, offset + 30).map((d) =>
              Row({
                rowId: d.seq,
                title: d.name,
                children: [
                  Text(
                    (data.spaces.find((s) => s.id === d.space)?.name || '共享') +
                      ' · ' +
                      d.author +
                      ' · ' +
                      new Date(d.changed).toLocaleDateString('zh-CN'),
                  ),
                  ...(d.deleted
                    ? [
                        Button('还原', () => mutate({ op: 'restore', id: d.id }, '已还原' + d.name), {
                          id: 'restore-' + d.seq,
                        }),
                      ]
                    : [
                        Button(
                          d.star ? '取消星标' : '添加星标',
                          () =>
                            mutate(
                              { op: 'star', id: d.id, star: !d.star },
                              (d.star ? '已取消星标：' : '已添加星标：') + d.name,
                            ),
                          { id: 'star-' + d.seq + '-' + Number(!!d.star) },
                        ),
                        Button('打开', () => mutate({ op: 'visit', id: d.id }, '已打开：' + d.name), {
                          id: 'open-' + d.seq,
                        }),
                        Button(
                          '管理',
                          () => change({ ...state, manage: d.id, version: d.version }, '管理' + d.name),
                          {
                            id: 'manage-' + d.seq,
                          },
                        ),
                      ]),
                ],
              }),
            ),
          }),
          ...(offset ? [Button('上一页', () => change({ ...state, offset: offset - 30 }, '上一页'))] : []),
          ...(offset + 30 < matches.length
            ? [Button('下一页', () => change({ ...state, offset: offset + 30 }, '下一页'))]
            : []),
        ],
      })
    },
  })
  const app = defineApp({ manifest, initialState: page.initialState, pages: { '/documents': page.describe } })
  return createMiddleware(app, {
    contextKey,
    contextScope: 'cloud:' + createHash('sha256').update(session).digest('hex'),
  })
}
