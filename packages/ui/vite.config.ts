import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { schemeHead } from './src/theme/scheme.js'

/**
 * The component gallery in `gallery/`: every primitive in both schemes and
 * both densities. The head gets the scheme bootstrap the same way a page
 * hosting the Studio does, so a reload in dark never flashes light.
 */
export default defineConfig({
  root: 'gallery',
  plugins: [
    react(),
    {
      name: 'vandra-scheme-head',
      transformIndexHtml: (html) => html.replace('<!-- vandra:scheme-head -->', schemeHead()),
    },
  ],
  resolve: { conditions: ['@vandracms/source'] },
  server: { port: 5176, strictPort: true },
})
