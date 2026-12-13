import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the app under /<repo>/
  base: process.env.VITE_BASE ?? '/',
  server: {
    host: true,
    proxy: { '/api': 'http://127.0.0.1:8000' },
    fs: { allow: ['..'] }, // the Pyodide engine bundles ../backend/molply_graph_core/*.py
  },
})
