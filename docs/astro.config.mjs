// @ts-check
import { defineConfig } from 'astro/config'

// A static site. The Studio runs on 4321 (`pnpm studio`), so the site uses 3000.
export default defineConfig({
  site: 'https://docs.vandracms.dev',
  server: { port: 3000 },
})
