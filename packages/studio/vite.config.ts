import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** The development harness in `app/`: the Studio on an in-memory store. */
export default defineConfig({
  root: 'app',
  plugins: [react()],
  resolve: { conditions: ['@vandra/source'] },
  server: { port: 5175, strictPort: true },
})
