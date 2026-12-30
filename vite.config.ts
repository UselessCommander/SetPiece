import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

// Appens navn står kun i src-tauri/tauri.conf.json.
const { productName } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))

export default defineConfig({
  plugins: [react(), { name: 'navn', transformIndexHtml: (html) => html.replaceAll('%NAVN%', productName) }],
  define: { __NAVN__: JSON.stringify(productName) },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/target/**'] } },
  build: { target: 'es2021' },
})
