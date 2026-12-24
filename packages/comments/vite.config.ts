import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type ViteDevServer } from 'vite'

/** Mounts the harness's Vandra server (`dev/server.ts`) under `/v1`, loaded from source by Vite. */
function vandraServer(): Plugin {
  return {
    name: 'vandra-dev-server',
    configureServer(server: ViteDevServer) {
      let handler: Promise<(request: Request) => Promise<Response>> | undefined
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (!req.url?.startsWith('/v1/')) return next()
        handler ??= server
          .ssrLoadModule('/server.ts')
          .then((module) => (module as typeof import('./dev/server.js')).createDevHandler())
        const origin = `http://${req.headers.host}`
        const gone = new AbortController()
        res.on('close', () => gone.abort())
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req)
        const response = await (await handler)(
          new Request(`${origin}${req.url}`, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body: body as BodyInit | undefined,
            duplex: 'half',
            signal: gone.signal,
          } as RequestInit),
        )
        const headers: Record<string, string> = {}
        response.headers.forEach((value, name) => {
          headers[name] = value
        })
        res.writeHead(response.status, headers)
        if (response.body && headers['content-type']?.startsWith('text/event-stream')) {
          Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
            .on('error', () => res.end())
            .pipe(res)
          return
        }
        res.end(Buffer.from(await response.arrayBuffer()))
      })
    },
  }
}

/** The harness in `dev/`: the Studio with comments, over HTTP to an in-memory server. */
export default defineConfig({
  root: 'dev',
  plugins: [react(), vandraServer()],
  resolve: { conditions: ['@vandracms/source'] },
  ssr: { resolve: { conditions: ['@vandracms/source'], externalConditions: ['@vandracms/source'] } },
  server: { port: 5179, strictPort: true },
})
