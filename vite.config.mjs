import { defineConfig } from 'vite'
export default defineConfig({
  root: 'src',
  publicDir: '../public',
  server: { fs: { deny: ['.env*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/*.sqlite*'] } },
  build: { outDir: '../dist', emptyOutDir: true },
})
