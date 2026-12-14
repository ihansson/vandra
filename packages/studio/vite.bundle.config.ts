import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** Builds the prebuilt Studio into `dist/app`: static files that work from any path. */
export default defineConfig({
  root: 'src/bundle',
  base: './',
  plugins: [react()],
  resolve: { conditions: ['@vandra/source'] },
  build: { outDir: '../../dist/app', emptyOutDir: true },
})
