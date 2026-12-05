import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Static page: relative base so it works on any static host (Vercel) under any path.
export default defineConfig({
  root: 'web',
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
})
