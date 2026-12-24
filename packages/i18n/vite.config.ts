import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** The harness in `dev/`: the Studio with the translation workflow, on an in-memory store. */
export default defineConfig({
  root: 'dev',
  plugins: [react()],
  resolve: { conditions: ['@vandracms/source'] },
  server: { port: 5177, strictPort: true },
})
