import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { schemeHead } from '../ui/src/theme/scheme.js'

/** Builds the prebuilt Studio into `dist/app`: static files that work from any path. */
export default defineConfig({
  root: 'src/bundle',
  base: './',
  plugins: [
    react(),
    {
      // Sets the stored scheme and density before the first paint, so a reload in dark never flashes light.
      name: 'vandra-scheme-head',
      transformIndexHtml: (html) => html.replace('<!-- vandra:scheme-head -->', schemeHead()),
    },
    {
      // The bundle contains other people's code, so their licence texts travel with it.
      name: 'vandra-third-party-notices',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'THIRD-PARTY-NOTICES.md',
          source: readFileSync(new URL('./THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8'),
        })
      },
    },
  ],
  resolve: { conditions: ['@vandracms/source'] },
  build: { outDir: '../../dist/app', emptyOutDir: true, chunkSizeWarningLimit: 1000 },
})
