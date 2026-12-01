import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    // Keep fonts and images as files so the guest page CSP can stay 'self' only.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        host: resolve(__dirname, 'host.html'),
        guest: resolve(__dirname, 'guest.html')
      }
    }
  }
})
