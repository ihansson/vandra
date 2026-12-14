/**
 * The adapter between Node's HTTP server and a `Request => Response`
 * function, which is all an app needs to mount Vandra. Frameworks that
 * already speak `Request` and `Response` (Next.js route handlers, Hono,
 * Remix, SvelteKit) need none of this: pass the handler straight to them.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

export type Fetch = (request: Request) => Promise<Response>

function toRequest(req: IncomingMessage, origin: string): Request {
  const headers = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
  const method = req.method ?? 'GET'
  const init: RequestInit & { duplex?: 'half' } = { method, headers }
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>
    init.duplex = 'half'
  }
  return new Request(new URL(req.url ?? '/', origin), init)
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {}
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  res.writeHead(response.status, headers)
  if (!response.body) return void res.end()
  await new Promise<void>((resolve, reject) => {
    const body = Readable.fromWeb(response.body as NodeReadableStream)
    body.on('error', reject)
    res.on('close', resolve)
    body.pipe(res)
  })
}

/** Serve `app` on `port`. `origin` is the address people use, such as `https://example.com`. */
export function listen(app: Fetch, port: number, hostname: string, origin?: string): Promise<Server> {
  const server = createServer((req, res) => {
    const base = origin ?? `http://${req.headers.host ?? `${hostname}:${port}`}`
    app(toRequest(req, base))
      .then((response) => send(res, response))
      .catch((error) => {
        console.error(error)
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('Internal error')
      })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, hostname, () => resolve(server))
  })
}
