// @ts-check
import { defineConfig } from 'astro/config'

/**
 * A static site: content is read from the files at build time and nothing
 * from Vandra runs in production. Uploads in public/media are copied as they are.
 *
 * The site runs on port 3000 because `vandra dev` uses 4321, Astro's default.
 */
export default defineConfig({
  server: { port: 3000 },
})
