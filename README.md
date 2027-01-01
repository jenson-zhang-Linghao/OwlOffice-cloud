# OwlOffice Cloud · 云文档

**[免登录在线体验](https://jenson-zhang-linghao.github.io/OwlOffice-cloud/)** · [快速开始](#快速开始) · [使用与部署](docs/guide.md) · [团队与权限](docs/team-management.md) · [开发与测试](#开发与测试)

OwlOffice Cloud 是面向个人和团队的自托管文档工作台。你可以在浏览器中管理文件、编辑 Office 文档、和同事一起写会议纪要，也可以给项目组临时开放一个文件夹。账号、权限和文档元数据存入 PostgreSQL，文件原件保存在服务器目录。

![OwlOffice Cloud 示例工作台，左侧是个人和团队目录，中间是最近文档，右侧是 Owl 助手](docs/screenshots/workspace.png)

## 在线演示

[打开 GitHub Pages Demo](https://jenson-zhang-linghao.github.io/OwlOffice-cloud/)，无需注册或连接数据库。

- 打开「产品需求文档 V2.0」，用编辑器自带的保存按钮保存，再从工作台重新打开。也可以新建 Markdown、脑图、流程图，或导入 PDF 批注。
- 点击「权限审批」，批量批准两条示例申请，查看临时授权和审计记录，再试试提前撤销。
- 文件和修改保存在当前浏览器的 IndexedDB 中，无法跨设备同步。清理网站数据、结束无痕会话或点击「Demo → 重置示例空间」都会丢失修改。请及时下载需要保留的文件，避免导入敏感资料。

团队和权限操作使用模拟数据，Owl 助手执行本地命令。协同文档入口会打开独立演示。真实账号、邀请、外链分享、多人协作和联网助手需要部署服务端。

按下方快速开始完成 `npm run setup:editors` 后，可直接运行 `npm run build:demo` 和 `npm run preview:demo`，访问终端提示的 `/OwlOffice-cloud/` 路径。`npm run test:demo` 使用本机 Chrome 验证演示。推送到 `main` 时，[Pages 工作流](.github/workflows/pages.yml) 会构建、测试并发布 `dist-demo/`。

## 可以做什么

| 场景 | 功能 |
| --- | --- |
| 个人文档 | 新建与导入、模板、搜索、星标、标签、批量移动、回收站 |
| 在线编辑 | 文字、电子表格、演示文稿、Markdown、思维导图、流程图、文本笔记，以及 PDF 导入和批注 |
| 演示生成 | 可选接入本机 pptgen，将可编辑大纲生成 PPTX，支持三套配色和两种页面比例 |
| 表格助手 | 公式生成、试算和解释，选区分析、查重、清理与批量修改预览 |
| 表格协同 | 团队 XLSX 自动保存、在线成员和选区、不同单元格合并和冲突副本 |
| 多人协作 | `.owd` 协同文档支持 Yjs 实时同步、评论、提及、图片和版本恢复 |
| 团队管理 | 角色、邀请、部门树、成员组、批量调权、空间用量和团队归档 |
| 访问控制 | 文件与文件夹独立授权、外链策略、权限申请、批量审批、到期回收和审计 |
| Owl 助手 | 通过 MDUI 和 MarkdownBrowser 查找文档、创建文件、检查权限。默认本地模式，可选接入 DeepSeek |

## 快速开始

准备 Git、Node.js 22.13+、npm 和正在运行的 PostgreSQL 13+。下面的命令使用一个新目录，方便将 Cloud 和五个编辑器放在一起。

```sh
mkdir OwlOffice
cd OwlOffice
git clone https://github.com/jenson-zhang-Linghao/OwlOffice-cloud.git cloud
cd cloud
npm ci
npm run setup:editors
```

[安装脚本](scripts/setup-editors.mjs) 会在 `cloud` 的同级目录获取指定版本的 [协同文档](https://github.com/jenson-zhang-Linghao/OwlOffice-notion)、[Markdown](https://github.com/jenson-zhang-Linghao/OwlOffice-markdown)、[思维导图](https://github.com/jenson-zhang-Linghao/OwlOffice-mind)、[PDF](https://github.com/jenson-zhang-Linghao/OwlOffice-pdf) 和 [流程图](https://github.com/jenson-zhang-Linghao/OwlOffice-flow)，安装其依赖并构建脑图引擎。文字、表格和演示组件通过 npm 安装。

已有编辑器工程时，可手动准备这五个目录和依赖，跳过 `setup:editors`。如果使用其他父目录，请在安装、构建和测试前设置环境变量 `OWLOFFICE_ROOT`，例如 `export OWLOFFICE_ROOT="$HOME/owloffice-editors"`。

### 连接数据库并启动

```sh
createdb owloffice_cloud
cp .env.example .env
```

按本机配置修改 `.env`。默认使用 `/tmp` 下的 PostgreSQL Unix socket。也可填写 `DATABASE_URL`，它优先于单独的连接参数。已有数据库可以跳过建库，首次启动会自动建表。应用账号需要在目标库中创建表、视图和函数的权限。

```sh
npm run dev
```

如需「新建 → 生成 PPT」，请另行准备 pptgen 的 Python 环境，并设置 `PPTGEN_ROOT`。公式助手和表格 Agent 可以本地运行。联网起草、生成和分析可选用 `DEEPSEEK_API_KEY`。[查看配置和操作示例](docs/guide.md#演示生成与表格助手)。

打开 [http://127.0.0.1:5180](http://127.0.0.1:5180)。点击「体验示例空间」可直接浏览示例文件。注册正式账号后，点击「团队文档」旁的加号创建第一个团队。

### 试用一次临时授权

1. 团队所有者邀请一位编辑者加入团队。用另一个浏览器配置文件登录被邀请账号。
2. 所有者在文件的「更多操作 → 文件权限」中选择限制访问，给该成员长期只读权限，保存后复制内部链接。
3. 成员在工作台打开文件的「更多操作 → 申请编辑权限」，申请 1 小时编辑权限。
4. 所有者在「团队管理 → 权限审批」中批准。成员重新打开文件即可编辑。到期后恢复只读，也可以在「权限审计 → 临时授权」里提前撤销。

上级目录和团队角色始终限制可申请的权限。详见[权限规则和审批流程](docs/guide.md#临时权限批量审批与权限审计)。

## 部署与存储

```sh
npm run build
npm start
```

- 服务默认监听 `127.0.0.1:5180`。对外部署时设置 `PUBLIC_ORIGIN`，在 HTTPS 反向代理上支持 WebSocket 和 SSE。协同文档使用单个 Cloud 写入实例。
- 文件目录默认为 `.data/files`，可用 `FILES_DIR` 指向持久卷。协同文档的图片和历史版本保存在 PostgreSQL。备份与恢复需要同时覆盖数据库和文件目录。
- 默认开放注册和示例空间。团队内部部署时，可在创建首个正式账号和团队后设置 `REGISTRATION_MODE=invite`、`DEMO_MODE=false`。
- 团队 `.xlsx` 自动同步，`.owd` 使用 Yjs 实时合编，其他文件按版本检查并发写入。单文件上限 50 MB，部分编辑器限制更低。PDF 通过导入打开。

完整配置见 [环境变量示例](.env.example) 和 [部署指南](docs/guide.md#数据与部署)。

## 开发与测试

前端使用 React、TypeScript 和 Vite，服务端使用 Node.js 和 PostgreSQL。

| 目录 | 内容 |
| --- | --- |
| [src](src) | 工作台、编辑器、团队管理、审批、审计和助手 |
| [server](server) | HTTP 服务、账号、文档存储、权限计算和回收任务 |
| [scripts](scripts) | 编辑器安装、前端适配和协同服务打包 |
| [templates](templates) | 空白文档及示例模板 |
| [tests](tests) | PostgreSQL 集成测试和浏览器端到端测试 |

`test:office` 覆盖公式、表格操作、双账号协同与撤权，使用模拟模型响应。仅在本机检测到 pptgen 时运行真实 PPTX 导出用例。测试会创建临时 PostgreSQL schema 和文件目录，数据库账号需有建 schema 权限。浏览器测试需要本机安装 Google Chrome，并先运行 `npm run build`。

```sh
npm test
npm run build
npm run test:editors
npm run test:office
npm run test:blocks
npm run test:teams
npm run test:org
npm run test:access
npm run test:folder-units
npm run test:requests
npm run test:temporary
```

若要从独立协同文档服务迁入已有账号和文档，请先阅读 [Cloud 迁移指南](https://github.com/jenson-zhang-Linghao/OwlOffice-notion/blob/b7f3734b28c561bba1e631821aeb9c94eb243288/docs/cloud.md)。
