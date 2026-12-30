// The server bundle ships alongside the Cloud server. No sibling checkout is
// needed at runtime, and the browser only loads this editor for .owd files.
import { build } from 'vite'
import { build as bundle } from 'esbuild'
import { resolve, join } from 'node:path'

const root = resolve(process.env.OWLOFFICE_ROOT || '..', 'notion')
await bundle({
  entryPoints: [join(root, 'server/cloud.mjs')],
  outfile: resolve('server/generated/blocks.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: {
    js: "import {createRequire as owlRequire} from 'node:module';const require=owlRequire(import.meta.url);",
  },
  external: ['bufferutil', 'utf-8-validate'],
})
await build({
  root,
  configFile: false,
  envFile: false,
  logLevel: 'error',
  base: '/editors/notion/',
  build: {
    rollupOptions: { input: join(root, 'cloud.html') },
    outDir: resolve('public/editors/notion'),
    target: 'esnext',
    emptyOutDir: true,
    license: { fileName: 'LICENSES.md' },
  },
})
