// Prepare the public editor sources without changing existing development checkouts.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.env.OWLOFFICE_ROOT || '..')
const revisions = {
  notion: 'b7f3734b28c561bba1e631821aeb9c94eb243288',
  markdown: '0d9469a034fd16832bb72e2aba37964e133f8a01',
  mind: 'f9a24c7b5d5d1840cf6b70d2f6ea83e438c0de7b',
  pdf: '60a9d1eda5c72d067198190456a30913c1cae2a1',
  flow: '7340d01c02f8b422328d2260301084fa6593d90d',
}
for (const [name, revision] of Object.entries(revisions)) {
  const cwd = join(root, name)
  const url = 'https://github.com/jenson-zhang-Linghao/OwlOffice-' + name + '.git'
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const npm = (...args) =>
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' })
  if (existsSync(cwd) && readdirSync(cwd).length) {
    if (
      !existsSync(join(cwd, '.git')) ||
      git('remote', 'get-url', 'origin') !== url ||
      git('rev-parse', 'HEAD') !== revision ||
      git('status', '--porcelain')
    ) {
      throw Error(cwd + ' 已存在且与指定版本不一致。请指定空的 OWLOFFICE_ROOT 目录，或手动准备编辑器。')
    }
    if (existsSync(join(cwd, 'node_modules')) && (name !== 'mind' || existsSync(join(cwd, 'dist/app.mjs')))) {
      console.log('已准备 ' + name)
      continue
    }
  } else {
    console.log('获取 ' + name + ' @ ' + revision.slice(0, 8))
    mkdirSync(cwd, { recursive: true })
    git('init', '-q')
    git('remote', 'add', 'origin', url)
    git('fetch', '--depth=1', 'origin', revision)
    git('checkout', '--detach', '-q', revision)
  }
  npm('ci', '--no-audit', '--no-fund')
  if (name === 'mind') npm('run', 'build')
}
