import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      input: {
        host: resolve(__dirname, 'host.html'),
        guest: resolve(__dirname, 'guest.html')
      }
    }
  }
})
