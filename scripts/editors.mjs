// Assemble isolated cloud editions of the sibling OwlOffice web apps.
// Only transform sources in memory. Changed upstream entry points fail the build.
import { build } from 'vite'
import { cp, readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const base = resolve(process.env.OWLOFFICE_ROOT || '..')
const demo = process.argv.includes('--demo')
if (!demo) await import('./blocks.mjs')
const output = resolve(demo ? 'dist-demo/editors' : 'public/editors')
const here = fileURLToPath(import.meta.url)
const runtime = await readFile(new URL('./frame.js', import.meta.url), 'utf8')
function edit(source, pattern, replacement) {
  if (typeof pattern === 'string' ? !source.includes(pattern) : !pattern.test(source)) {
    throw Error('编辑器入口已变化，请更新适配器：' + pattern)
  }
  return source.replace(pattern, () => replacement)
}
function wrap(source, start, tail) {
  return (
    edit(
      source,
      start,
      runtime +
        '\nwindow.owlOpen = async function(cloudFile, readOnly, saveToCloud){\n' +
        'prepareFrame(readOnly,saveToCloud);\n' +
        start,
    ) +
    '\n' +
    tail +
    '\n}\n'
  )
}
function markdown(source) {
  source = edit(
    source,
    'const drafts = new DraftStore()',
    'const cloudFileBytes = await cloudFile.arrayBuffer(); const drafts = {available:false}',
  )
  source = edit(
    source,
    'await drafts.restore(samples[language])',
    `(() => {
    const document={name:cloudFile.name.replace(/\\.[^.]+$/, ''),markdown:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(cloudFileBytes)}
    return {document,baseline:document}
  })()`,
  )
  source = edit(source, /async function persist\(\) \{[\s\S]*?\n\}/, 'function persist() {}')
  source = edit(source, /setupVersions\(drafts,[\s\S]*?\n\}\)/, '')
  source = edit(source, /function saveDocument\(\) \{[\s\S]*?\n\}/, 'function saveDocument(){saveToCloud()}')
  return wrap(
    source,
    'const cloudFileBytes = await cloudFile.arrayBuffer();',
    `
    filename.readOnly=true
    const saveTool = document.querySelector('.save-button')
    saveTool.textContent='保存'
    saveTool.title='保存到云端 (Ctrl/⌘ + S)'
    saveTool.setAttribute('aria-label','保存到云端')
    document.querySelector('.ribbon').prepend(saveTool)
    document.querySelector('.file-extension').textContent=cloudFile.name.slice(cloudFile.name.lastIndexOf('.'))
    styleFrame('.app-header,#local-status,#versions-toggle{display:none!important} #app:not(.focus-mode){grid-template-rows:auto minmax(0,1fr) auto} #app:not(.focus-mode):has(#find-bar:not([hidden])){grid-template-rows:auto auto minmax(0,1fr) auto}')
    if(readOnly)styleFrame('.ribbon,#splitter,.source-pane,#sync-scroll,.pane-header,footer{display:none!important} #app,#split-workspace,.preview-pane{grid-template-rows:minmax(0,1fr)!important;grid-template-columns:1fr!important} #workspace{grid-row:1}')
    return {
      dirty:()=>baseline.markdown!==draft.markdown,
      snapshot:async()=>{
        const captured=draft
        return {blob:new Blob([captured.markdown],{type:'text/markdown'}),commit(){baseline=captured}}
      }
    }`,
  )
}
function flow(source) {
  source = edit(source, /let diagram = \(demos\.find[^\n]+/, 'let diagram = newDiagram();')
  source = edit(
    source,
    /async function saveFile\(\) \{[\s\S]*?\n\}\n\nasync function openFile[\s\S]*?\n\}/,
    'function saveFile(){saveToCloud()} function openFile(){showNotice("请返回云文档导入文件")}',
  )
  source = edit(
    source,
    /function loadScratchpad\([\s\S]*?\n\}\n\nfunction updateScratchpad[\s\S]*?\n\}/,
    'function loadScratchpad(){return []} function updateScratchpad(edit){edit();renderPalette(libraryQuery)}',
  )
  source = edit(source, /window.addEventListener\("beforeunload"[^\n]+/, '')
  source = edit(
    source,
    'case "new": if (allowReplace()) replaceDiagram(newDiagram(), false); break;',
    'case "new": return;',
  )
  source = edit(source, '"本地 VSDX"', '"云文档"')
  return wrap(
    source,
    'const app = document.querySelector<HTMLDivElement>("#app")!;',
    `
    title.readOnly=true
    styleFrame('[data-action="open"],[data-action="demos"],[data-action="new"]{display:none!important}')
    if(readOnly){
      styleFrame('.header,.ribbon,.palette,.inspector,.pages>[data-action]{display:none!important} #app{grid-template-rows:1fr 37px}.editor{grid-template-columns:1fr!important} #paper{pointer-events:none}')
      lockChanges('#page-tabs,.status-right')
    }
    const loaded=await readVsdx(await cloudFile.arrayBuffer())
    replaceDiagram(loaded,true,filenameStem(cloudFile.name))
    return {dirty,snapshot:async()=>{
      if(busy)throw Error('请等待流程图加载完成')
      const capture=fileState()
      const bytes=await writeVsdx(structuredClone(drawings()))
      return {blob:new Blob([bytes],{type:vsdxMime}),commit(){saved=capture;updateControls()}}
    }}`,
  )
}
function pdf(source) {
  source = edit(source, 'async function download() {', 'async function snapshot() {')
  source = edit(
    source,
    /    const url = URL\.createObjectURL\(new Blob\(\[Uint8Array\.from\(data\)\][\s\S]*?\n  \} finally \{/,
    `    return {blob:new Blob([Uint8Array.from(data)],{type:'application/pdf'}),commit(){session.saved=state;updateChrome()}}
  } finally {`,
  )
  source = edit(
    source,
    'exportButton.onclick = () => { void download(); };',
    'exportButton.onclick = saveToCloud;',
  )
  source = edit(source, '    void download();', '    saveToCloud();')
  source = edit(
    source,
    "exportButton.title = saving ? t('exporting') : t('exportPdf');",
    "exportButton.title = saving ? '保存中…' : '保存到云端 (Ctrl/⌘ + S)';",
  )
  source = edit(
    source,
    "void demo().then(data => load(data, 'Studio project brief.pdf')).catch(renderProblem);",
    '',
  )
  source = edit(source, "    setMode('edit');", "    setMode(readOnly?'view':'edit');")
  source = edit(
    source,
    'async function openFile(file?: File) {',
    'async function openFile(file?: File) { return;',
  )
  return wrap(
    source,
    'const modes = {',
    `
    exportButton.textContent='保存'
    exportButton.setAttribute('aria-label','保存到云端')
    styleFrame('#open,#language-switch,.brand-icon{display:none!important} #export{width:auto;padding:0 12px;white-space:nowrap}')
    if(readOnly){
      styleFrame('.top-actions,#ribbon .tool-group:not(:first-child),#show-page-menu,#rotate-left,#rotate-right{display:none!important}')
      lockChanges('#find,#sidebar,#previous,#next,#zoom-in,#zoom-out,#zoom-fit,#page-number,#show-sidebar,#tool-panel,#search')
    }
    await load(new Uint8Array(await cloudFile.arrayBuffer()),cloudFile.name)
    if(!editor)throw Error('无法打开 PDF，请检查文件是否损坏或加密')
    return {dirty:()=>editor.state!==editor.saved,snapshot}`,
  )
}
function mind(source) {
  source = edit(source, /const demoMode = [^\n]+/, 'const demoMode = true;')
  source = edit(
    source,
    /  try \{\n    const restored = demoMode[\s\S]*?workspace \?\?= exampleDocument\(\);/,
    `
    const loaded=await importXmind(cloudFile,cloudFile.name)
    workspace=loaded.document
    workspace.fileSaved=true
    originalArchive=loaded.archive`,
  )
  source = edit(
    source,
    "else if (demoMode) saveStatus('demo', t('演示模式'));",
    "else if (demoMode) saveStatus('unsaved', '未保存');",
  )
  source = edit(
    source,
    "if (demoMode) document.title = t('OwlOffice Mind · 在线演示');",
    'document.title = cloudFile.name;',
  )
  source = edit(source, '    el: canvas,', '    el: canvas, readonly:readOnly,')
  source = edit(
    source,
    'async function openFile(file, handle) {',
    'async function openFile(file, handle) { return;',
  )
  source = edit(
    source,
    'async function saveFile(saveAs = false) {',
    'async function saveFile(saveAs = false) { if(!saveAs)return saveToCloud();',
  )
  source = edit(source, /start\(\).catch\(error => \{[\s\S]*?\n\}\);/, '')
  return wrap(
    source,
    'const $ = id => document.getElementById(id);',
    `
    styleFrame('#new-document,#import,#language-switch{display:none!important}')
    if(readOnly){
      styleFrame('header,.ribbon,#sheet-actions,#sheets .icon-button,#quick-tag-menu,#toggle-replace{display:none!important}')
      lockChanges('#sheets .sheet,#map-canvas,#outline,#search,#search-previous,#search-next')
    }
    await start()
    $('document-title').readOnly=true
    return {
      dirty:()=>!workspace.fileSaved,
      snapshot:async()=>{
        if(switching||filePending)throw Error('请等待脑图加载完成')
        commitCanvasText()
        await Promise.resolve()
        syncRoot()
        const revision=editRevision
        const blob=await exportXmind(structuredClone(workspace),originalArchive)
        return {blob,commit(){if(revision===editRevision)workspace.fileSaved=true;renderFileStatus()}}
      }
    }`,
  )
}
async function latest(path) {
  const info = await stat(path)
  if (!info.isDirectory()) return info.mtimeMs
  return Math.max(
    info.mtimeMs,
    ...(await Promise.all((await readdir(path)).map((name) => latest(join(path, name))))),
  )
}
await mkdir(output, { recursive: true })
for (const [name, transform] of Object.entries({ mind, flow, markdown, pdf })) {
  const root = join(base, name)
  const outDir = join(output, name)
  const entry = join(root, 'src/main.ts')
  const inputs = [
    here,
    resolve('scripts/frame.js'),
    join(root, 'package-lock.json'),
    ...(name === 'mind' ? [join(root, 'dist')] : [join(root, 'src'), join(root, 'index.html')]),
  ]
  const stamp = String(Math.max(...(await Promise.all(inputs.map(latest)))))
  const cache = resolve('.data/' + name + '-build')
  if (
    !demo &&
    !process.argv.includes('--force') &&
    (await readFile(cache, 'utf8').catch(() => '')) === stamp &&
    (await stat(join(outDir, 'index.html')).catch(() => false))
  )
    continue
  console.log('构建 OwlOffice ' + name)
  if (name === 'mind') {
    await cp(join(root, 'dist'), outDir, { recursive: true, filter: (file) => !file.endsWith('.map') })
    await writeFile(join(outDir, 'app.mjs'), mind(await readFile(join(root, 'dist/app.mjs'), 'utf8')))
    await cp(join(root, 'engine/LICENSE'), join(outDir, 'engine/LICENSE'))
  } else {
    const plugins = [
      {
        name: 'cloud-frame',
        enforce: 'pre',
        transform(code, id) {
          if (id === entry)
            return demo ? transform(code).replaceAll('保存到云端', '保存到本浏览器') : transform(code)
        },
      },
    ]
    const url = (demo ? '/OwlOffice-cloud/' : '/') + 'editors/' + name + '/'
    if (name === 'pdf') {
      const { siteConfig } = await import(pathToFileURL(join(root, 'site.mjs')))
      plugins.push(siteConfig('http://localhost' + url).plugin)
    }
    await build({
      root,
      configFile: false,
      base: url,
      envFile: false,
      logLevel: 'error',
      plugins,
      build: { outDir, target: 'esnext', emptyOutDir: true, license: { fileName: 'LICENSES.md' } },
    })
    if (name === 'pdf')
      for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        await cp(join(root, 'node_modules/pdfjs-dist', folder), join(outDir, 'pdf-assets', folder), {
          recursive: true,
        })
      }
  }
  if (name === 'mind' || name === 'flow') await cp(join(root, 'LICENSE'), join(outDir, 'LICENSE'))
  if (demo) continue
  await mkdir('.data', { recursive: true })
  await writeFile(cache, stamp)
}
