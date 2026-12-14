import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'app',
  plugins: [react()],
  resolve: { conditions: ['@vandra/source'] },
  server: { port: 5174, strictPort: true },
})
