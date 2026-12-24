/**
 * Mode D: Vandra embedded in an app of its own. The app serves the site, and
 * mounts the CMS at /cms: the API under /cms/v1/, MCP at /cms/mcp and the
 * Studio at /cms/studio/. Pages read content in-process, with no network hop,
 * from the same host the handler uses.
 *
 * Run it with `node src/app.ts` (Node 22.18 or later runs TypeScript).
 */
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { createClient } from '@vandracms/client'
import { createHost } from '@vandracms/core'
import { createMcpHandler } from '@vandracms/mcp'
import { createHandler } from '@vandracms/server'
import { downloadUrl } from '@vandracms/server/node'
import { createStudioServer } from '@vandracms/studio/serve'
import type { Schema } from '../schema.ts'
import config from '../vandra.config.ts'
import { type Fetch, listen } from './node-http.ts'
import { renderPage } from './site.ts'

const BASE = '/cms'

// One host for the API, MCP and the site's own reads. Refuses to start without an auth plugin.
const host = createHost(config, { mode: 'hosted', assetRoute: `${BASE}/v1/assets/` })
const cms = createHandler(host, {
  basePath: BASE,
  download: downloadUrl,
  mcp: (h) => ({ handle: createMcpHandler(h, { download: downloadUrl }) }),
})
// The Studio, built with the plugins of vandra.studio.ts, as `vandra start` builds it.
const studioConfig = path.resolve('vandra.studio.ts')
const studio = await createStudioServer({
  basePath: `${BASE}/studio`,
  apiBasePath: BASE,
  projectDir: process.cwd(),
  ...(existsSync(studioConfig) ? { studioConfig } : {}),
})
// Server-side code reads published content in-process, as an anonymous visitor.
const content = createClient<Schema>({ core: host.core })

const app: Fetch = async (request) => {
  const { pathname } = new URL(request.url)
  if (pathname === `${BASE}/studio` || pathname.startsWith(`${BASE}/studio/`)) {
    const answer = await studio.handle(request)
    if (answer) return answer
  }
  // The API, and the files of an asset store that serves from a path on this server, such as /media.
  if (pathname === BASE || pathname.startsWith(`${BASE}/`) || pathname.startsWith('/media/'))
    return cms(request)
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Not found', { status: 404 })
  return renderPage(content, pathname)
}

const port = Number(process.env.PORT ?? 3000)
const hostname = process.env.HOST ?? '0.0.0.0'
const server = await listen(app, port, hostname, process.env.PUBLIC_URL)
const { port: bound } = server.address() as AddressInfo
const shown = hostname === '0.0.0.0' || hostname === '::' ? 'localhost' : hostname
console.log(`Site    http://${shown}:${bound}/`)
console.log(`Studio  http://${shown}:${bound}${BASE}/studio/`)
console.log(`API     http://${shown}:${bound}${BASE}/v1/`)

async function stop() {
  server.close()
  server.closeAllConnections()
  await studio.close?.()
  await content.close()
  await cms.close()
  process.exit(0)
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
