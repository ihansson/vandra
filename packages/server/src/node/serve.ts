/**
 * Run the handler on Node's HTTP server. `vandra dev` and `vandra start` use
 * this. A local server binds to the loopback interface and refuses any
 * other, because it runs every request as the local user with no login. A
 * hosted server binds where it is told, and its host has already refused to
 * start without an auth plugin.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { AnyConfig, ConfigInput, Host } from '@vandracms/core'
import { isLoopbackHost } from '../guard.js'
import { createHandler, type Handler, type HandlerOptions } from '../handler.js'
import { downloadUrl } from './download.js'

export interface ServeOptions extends HandlerOptions {
  /** Default 4321. 0 picks a free port. */
  port?: number
  /**
   * Default `127.0.0.1`. A local server only binds to a loopback address. A
   * hosted one takes any, such as `0.0.0.0` for every interface.
   */
  hostname?: string
  /**
   * The address people reach the server at, such as `https://cms.example.com`,
   * when it sits behind a proxy that ends TLS. Requests are then read as
   * addressed to it, so a browser's `Origin` matches the server's own origin
   * and the Studio on the same site is allowed. Only its origin is used.
   * Without it, requests are read as `http://` and the `Host` header they carry.
   */
  publicUrl?: string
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

function toRequest(req: IncomingMessage, origin: string, publicUrl: URL | undefined): Request {
  const headers = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!)
  if (publicUrl) headers.set('host', publicUrl.host)
  const controller = new AbortController()
  req.on('close', () => {
    if (!req.complete) controller.abort()
  })
  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD'
  return new Request(new URL(req.url ?? '/', publicUrl?.origin ?? origin), {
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
    res.on('close', () => {
      // A client that goes away while a stream is still open, such as a
      // change feed, cancels the stream, so its producer stops.
      if (!res.writableFinished) body.destroy()
      resolve()
    })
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
  const { wrap, publicUrl: publicUrlOption, port, hostname: _hostname, ...handlerOptions } = options
  let publicUrl: URL | undefined
  if (publicUrlOption !== undefined) {
    try {
      publicUrl = new URL(publicUrlOption)
    } catch {
      throw new TypeError(
        `publicUrl must be an address such as https://cms.example.com, not "${publicUrlOption}".`,
      )
    }
    if (publicUrl.protocol !== 'https:' && publicUrl.protocol !== 'http:')
      throw new TypeError(`publicUrl must be an http or https address, not "${publicUrlOption}".`)
  }
  const handler = createHandler(config, { mode: 'local', download: downloadUrl, ...handlerOptions })
  const answer = wrap ? wrap(handler) : handler
  // A host the caller made is theirs to close when starting fails, since
  // they may try again with it, as `vandra dev` does on the next port.
  const abandon = () => (handler.host === config ? Promise.resolve() : handler.close())
  if (handler.host.mode === 'local' && !isLoopbackHost(hostname.includes(':') ? `[${hostname}]` : hostname)) {
    await abandon()
    throw new Error(
      `A local Vandra server runs every request as you, without a login, so it only binds to localhost, not "${hostname}". Use a hosted config with an auth plugin to serve on the network.`,
    )
  }

  let origin = ''
  const server = createServer((req, res) => {
    void (async () => {
      try {
        await sendResponse(res, await answer(toRequest(req, origin, publicUrl)))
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
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port ?? 4321, hostname, () => resolve())
    })
  } catch (error) {
    await abandon()
    throw error
  }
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
      await handler.close()
    },
  }
}
