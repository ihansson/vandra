// @ts-check
import { defineConfig } from 'astro/config'
import { codeTheme } from './src/lib/code-theme.mjs'

// A static site. The Studio runs on 4321 (`pnpm studio`), so the site uses 3000.
export default defineConfig({
  site: 'https://docs.vandracms.dev',
  server: { port: 3000 },
  // The specification's code samples, in the same greys as the guides'.
  markdown: { shikiConfig: { theme: codeTheme } },
})
