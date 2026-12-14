/**
 * Run the handler on Node's HTTP server. `vandra dev` uses this. A local
 * server binds to the loopback interface and refuses any other, because it
 * runs every request as the local user with no login.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { AnyConfig, ConfigInput, Host } from '@vandra/core'
import { isLoopbackHost } from '../guard.js'
import { createHandler, type Handler, type HandlerOptions } from '../handler.js'
import { downloadUrl } from './download.js'

export interface ServeOptions extends HandlerOptions {
  /** Default 4321. 0 picks a free port. */
  port?: number
  /** Default `127.0.0.1`. A local server only binds to a loopback address. */
  hostname?: string
  /**
   * Put something in front of the handler, such as the Studio that
   * `vandra dev` serves beside the API. It gets each request and the handler,
   * and answers the request itself or passes it on.
   */
  wrap?: (handler: Handler) => (request: Request) => Promise<Response>
}

export interface RunningServer {
  /** The address the server answers at, such as `http://127.0.0.1:4321`. */
  readonly url: string
  readonly port: number
  readonly handler: Handler
  readonly server: Server
  /** Stop accepting requests, then close the host and its store. */
  close(): Promise<void>
}

function toRequest(req: IncomingMessage, origin: string): Request {
  const headers = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
  const controller = new AbortController()
  req.on('close', () => {
    if (!req.complete) controller.abort()
  })
  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD'
  return new Request(new URL(req.url ?? '/', origin), {
    method,
    headers,
    signal: controller.signal,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
  } as RequestInit)
}

async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {}
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  res.writeHead(response.status, response.statusText, headers)
  if (!response.body) {
    res.end()
    return
  }
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
  await new Promise<void>((resolve, reject) => {
    body.on('error', reject)
    res.on('close', resolve)
    body.pipe(res)
  })
}

/**
 * Start a server. The mode defaults to `local`, so the config needs no auth
 * plugin. Pass `mode: 'hosted'` and a `hostname` to serve beyond this machine.
 */
export async function serve(
  config: AnyConfig | ConfigInput | Host,
  options: ServeOptions = {},
): Promise<RunningServer> {
  const hostname = options.hostname ?? '127.0.0.1'
  const { wrap, ...handlerOptions } = options
  const handler = createHandler(config, { mode: 'local', download: downloadUrl, ...handlerOptions })
  const answer = wrap ? wrap(handler) : handler
  if (handler.host.mode === 'local' && !isLoopbackHost(hostname.includes(':') ? `[${hostname}]` : hostname))
    throw new Error(
      `A local Vandra server runs every request as you, without a login, so it only binds to localhost, not "${hostname}". Use a hosted config with an auth plugin to serve on the network.`,
    )

  let origin = ''
  const server = createServer((req, res) => {
    void (async () => {
      try {
        await sendResponse(res, await answer(toRequest(req, origin)))
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(
            JSON.stringify({
              error: { code: 'internal', message: 'The server failed to answer this request.' },
            }),
          )
        } else res.destroy(error as Error)
      }
    })()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 4321, hostname, () => resolve())
  })
  const address = server.address() as AddressInfo
  const shown = address.family === 'IPv6' ? `[${address.address}]` : address.address
  origin = `http://${shown}:${address.port}`

  return {
    url: origin,
    port: address.port,
    handler,
    server,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
      await handler.host.close()
    },
  }
}
