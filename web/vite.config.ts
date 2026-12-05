import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Static page: relative base so it works on GitHub Pages under any repo name.
export default defineConfig({
  root: 'web',
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
})
