import { sheetBridge } from './scripts/sheet-bridge.mjs'
import { defineConfig } from 'vite'
export default defineConfig(({ mode }) => ({
  root: 'src',
  publicDir: mode === 'demo' ? false : '../public',
  base: mode === 'demo' ? '/OwlOffice-cloud/' : '/',
  optimizeDeps: { exclude: ['@owloffice/spreadsheet'] },
  plugins: [
    sheetBridge(),
    mode === 'demo'
      ? {
          name: 'demo-assets',
          transformIndexHtml(html) {
            return html
              .replace('OwlOffice 云文档</title>', 'OwlOffice 云文档 · 在线演示</title>')
              .replace('href="/owl.svg"', 'href="/OwlOffice-cloud/owl.svg"')
          },
          async writeBundle() {
            const { cp } = await import('node:fs/promises')
            await cp('templates', 'dist-demo/templates', { recursive: true })
            for (const name of ['owl.svg', 'assistant.svg']) await cp('public/' + name, 'dist-demo/' + name)
          },
        }
      : false,
  ],
  server: { fs: { deny: ['.env*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/*.sqlite*'] } },
  build: { outDir: mode === 'demo' ? '../dist-demo' : '../dist', emptyOutDir: true },
}))
