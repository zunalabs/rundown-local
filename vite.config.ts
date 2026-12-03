import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    // Keep fonts and images as files so the page CSP can stay 'self' only.
    assetsInlineLimit: 0,
    rollupOptions: { input: resolve(__dirname, 'index.html') }
  }
})
