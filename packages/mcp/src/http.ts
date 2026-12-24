/**
 * MCP over streamable HTTP (spec sections 07 and 10): the hosted server
 * mounts this at `/mcp`. Each request is authenticated by the host's auth
 * plugins, exactly like a request to the HTTP API, and answered by a server
 * built for that actor, so the tool list is the actor's and nobody else's.
 *
 * The transport is stateless: no `Mcp-Session-Id`, no long-lived stream.
 * Every POST carries its own credentials and gets a JSON answer, so the
 * handler runs on any number of instances behind a load balancer and a
 * revoked token stops working on the next request.
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {
  type Actor,
  type ErrorCode,
  type Host,
  isAnonymous,
  isVandraError,
  VandraError,
} from '@vandracms/core'
import { agentActor, createMcpServer, type HostSource, type McpServerOptions } from './server.js'

export interface McpHttpOptions extends Omit<McpServerOptions, 'actor' | 'root'> {
  /**
   * Names, besides localhost, that a local server answers to. A local host
   * refuses other `Host` headers, which stops DNS rebinding. Hosted hosts are
   * not checked: the server in front of them is.
   */
  allowedHosts?: readonly string[]
  /**
   * Let a request with no credentials in, as the anonymous actor, which can
   * only read published content. Default false: an anonymous request is
   * answered 401 with `WWW-Authenticate: Bearer`, so the client asks for a token.
   */
  allowAnonymous?: boolean
  /** The largest request body, in bytes. Default 10 MB, so a base64 upload fits. */
  maxBodySize?: number
  /** Called with every error answered with a 5xx status. Defaults to `console.error`. */
  onError?: (error: unknown, request: Request) => void
}

export type McpHandler = (request: Request) => Promise<Response>

const DEFAULT_MAX_BODY = 10 * 1024 * 1024
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const ALLOWED_HEADERS =
  'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID'

function hostnameOf(host: string): string {
  const name = host.toLowerCase()
  if (name.startsWith('[')) return name.slice(0, name.indexOf(']') + 1)
  return name.replace(/:\d+$/, '')
}

function ownOrigin(request: Request): string {
  const url = new URL(request.url)
  const host = request.headers.get('host')
  return host ? `${url.protocol}//${host}` : url.origin
}

/** A JSON-RPC error with no id, which is what a client gets when the request never reached the MCP server. */
function rpcError(
  status: number,
  code: ErrorCode,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: status === 401 ? -32001 : -32000, message, data: { code } },
    }),
    { status, headers: { 'Content-Type': 'application/json', ...headers } },
  )
}

function challenge(message: string): Response {
  return rpcError(401, 'unauthenticated', message, {
    'WWW-Authenticate': 'Bearer realm="vandra", error="invalid_token"',
  })
}

/**
 * The handler to mount at `/mcp`. Takes the same host the HTTP API runs on,
 * or a `HostSource` asked once per request.
 */
export function createMcpHandler(source: Host | HostSource, options: McpHttpOptions = {}): McpHandler {
  const { allowedHosts, allowAnonymous = false, maxBodySize = DEFAULT_MAX_BODY, onError, ...server } = options
  const report = onError ?? ((error: unknown) => console.error(error))
  const resolve = async () => (typeof source === 'function' ? await source() : source)

  function corsFor(request: Request, host: Host): Record<string, string> {
    const origin = request.headers.get('origin')
    if (!origin || origin === ownOrigin(request) || !host.config.origins.includes(origin)) return {}
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
      Vary: 'Origin',
    }
  }

  async function answer(request: Request, host: Host): Promise<Response> {
    if (host.mode === 'in-process')
      throw new TypeError(
        'An in-process host serves no requests. Create the host with mode "local" or "hosted".',
      )

    if (host.mode === 'local') {
      const name = hostnameOf(request.headers.get('host') ?? new URL(request.url).host)
      const loopback = LOOPBACK.has(name) || name.endsWith('.localhost')
      if (!loopback && !allowedHosts?.some((allowed) => allowed.toLowerCase() === name))
        return rpcError(
          403,
          'forbidden',
          `A local Vandra server only answers requests addressed to localhost, not to "${name}".`,
        )
    }

    const origin = request.headers.get('origin')
    const crossOrigin = origin !== null && origin !== ownOrigin(request)
    if (crossOrigin && !host.config.origins.includes(origin))
      return rpcError(403, 'forbidden', `Requests from the origin "${origin}" are not allowed.`)
    if (origin === null && request.headers.has('cookie') && !request.headers.has('authorization'))
      return rpcError(403, 'forbidden', 'A request authenticated by cookie must carry an Origin header.')

    if (request.method === 'OPTIONS') {
      if (!crossOrigin) return new Response(null, { status: 204 })
      return new Response(null, {
        status: 204,
        headers: {
          ...corsFor(request, host),
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': ALLOWED_HEADERS,
          'Access-Control-Max-Age': '600',
        },
      })
    }
    // Stateless: there is no session to stream to or to end.
    if (request.method !== 'POST')
      return rpcError(405, 'unsupported', 'This MCP server is stateless. Send requests with POST.', {
        Allow: 'POST',
      })

    const length = Number(request.headers.get('content-length') ?? 0)
    if (length > maxBodySize)
      return rpcError(413, 'validation', `The request body is over ${maxBodySize} bytes.`)

    let actor: Actor
    try {
      actor = await host.authenticate(request)
    } catch (error) {
      if (isVandraError(error) && error.code === 'unauthenticated') return challenge(error.message)
      throw error
    }
    if (isAnonymous(actor) && !allowAnonymous)
      return challenge('MCP needs credentials. Send a token in the Authorization header.')
    // A local request with no credentials is the local user, recorded as an agent.
    if (host.mode === 'local' && (actor.id === 'local' || actor.id.startsWith('local:')))
      actor = agentActor(actor)

    const mcp = createMcpServer(host, { ...server, actor })
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxBodySize,
    })
    await mcp.connect(transport)
    try {
      return await transport.handleRequest(request)
    } finally {
      await mcp.close()
    }
  }

  return async (request) => {
    let host: Host | undefined
    try {
      host = await resolve()
      const response = await answer(request, host)
      const cors = corsFor(request, host)
      if (Object.keys(cors).length === 0) return response
      const headers = new Headers(response.headers)
      for (const [key, value] of Object.entries(cors)) headers.set(key, value)
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    } catch (error) {
      report(error, request)
      const message =
        error instanceof VandraError || error instanceof TypeError ? error.message : 'Internal error.'
      return rpcError(500, 'internal', message)
    }
  }
}
