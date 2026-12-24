import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { schemeHead } from '../ui/src/theme/scheme.js'

/** The development harness in `app/`: the Studio on an in-memory store. */
export default defineConfig({
  root: 'app',
  plugins: [
    react(),
    {
      // Sets the stored scheme and density before the first paint, so a reload in dark never flashes light.
      name: 'vandra-scheme-head',
      transformIndexHtml: (html) => html.replace('<!-- vandra:scheme-head -->', schemeHead()),
    },
  ],
  resolve: { conditions: ['@vandracms/source'] },
  server: { port: 5175, strictPort: true },
})
