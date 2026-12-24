/**
 * The demo Studio the browser checks run against. With `STUDIO_URL` set, a
 * server you started (`pnpm --filter @vandracms/studio dev`) is used as it is;
 * otherwise the same Vite dev server is started here on a free port and
 * closed when the checks end.
 */
import { join } from 'node:path'
import { createServer } from 'vite'

export async function devServer() {
  if (process.env.STUDIO_URL)
    return { base: process.env.STUDIO_URL.replace(/\/$/, ''), close: async () => {} }
  const root = join(import.meta.dirname, '..')
  const vite = await createServer({
    configFile: join(root, 'vite.config.ts'),
    root: join(root, 'app'),
    server: { port: 0, strictPort: false },
    logLevel: 'error',
  })
  await vite.listen()
  return { base: vite.resolvedUrls.local[0].replace(/\/$/, ''), close: () => vite.close() }
}
