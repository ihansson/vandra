/**
 * The request rules that keep another site from acting through a browser
 * (spec section 10, "Security baseline"): the Host check of a local server,
 * CORS, and the content type and Origin rules for requests a browser could
 * send on its own.
 */
import { HttpError } from './respond.js'

/** Request headers a cross-origin caller may send, besides the CORS-safelisted ones. */
export const ALLOWED_HEADERS = ['Authorization', 'Content-Type', 'If-None-Match', 'Vandra-Upload']
/** Response headers a cross-origin caller may read. */
export const EXPOSED_HEADERS = ['ETag', 'Vandra-Cache-Tags']

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function hostnameOf(host: string): string {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1).toLowerCase()
  return host.split(':')[0]!.toLowerCase()
}

export function isLoopbackHost(host: string): boolean {
  const name = hostnameOf(host)
  return LOOPBACK_HOSTS.has(name) || name.endsWith('.localhost')
}

/**
 * A local server trusts whoever reaches it, so it must not be reachable
 * under another name. A page on any site can point its own hostname at
 * 127.0.0.1 (DNS rebinding) and would then be same-origin with the server.
 * Checking `Host` closes that.
 */
export function checkHost(request: Request, allowedHosts: readonly string[] | undefined): void {
  const host = request.headers.get('host') ?? new URL(request.url).host
  if (isLoopbackHost(host)) return
  if (allowedHosts?.some((allowed) => allowed.toLowerCase() === hostnameOf(host))) return
  throw new HttpError(
    403,
    'forbidden',
    `A local Vandra server only answers requests addressed to localhost, not to "${host}". Add the name to allowedHosts if it is yours.`,
  )
}

/** The request's own origin, as the browser would write it in `Origin`. */
function ownOrigin(request: Request): string {
  const url = new URL(request.url)
  const host = request.headers.get('host')
  return host ? `${url.protocol}//${host}` : url.origin
}

export interface OriginPolicy {
  /** Origins listed in the config. */
  origins: readonly string[]
  /**
   * False on a server where an `Authorization` header signs nobody in, which
   * is a local server: it trusts whoever reaches it, so the header is no
   * sign that the caller is not a browser page. Default true.
   */
  authorization?: boolean
}

/** Whether a cross-origin caller from `origin` is allowed. The server's own origin always is. */
export function originAllowed(request: Request, origin: string, policy: OriginPolicy): boolean {
  return origin === ownOrigin(request) || policy.origins.includes(origin)
}

/** CORS headers for a response to an allowed cross-origin caller. */
export function corsHeaders(request: Request, policy: OriginPolicy): Record<string, string> {
  const origin = request.headers.get('origin')
  if (!origin || origin === ownOrigin(request) || !policy.origins.includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Expose-Headers': EXPOSED_HEADERS.join(', '),
    Vary: 'Origin',
  }
}

/** The answer to a CORS preflight. Origins not in the config get no CORS headers and a 403. */
export function preflight(request: Request, policy: OriginPolicy): Response {
  const origin = request.headers.get('origin')
  if (!origin || !originAllowed(request, origin, policy))
    throw new HttpError(403, 'forbidden', 'Cross-origin requests from this origin are not allowed.')
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': ALLOWED_HEADERS.join(', '),
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  })
}

/**
 * The Origin rules for a request that changes something or reads with the
 * caller's rights, when the credentials could have been attached by the
 * browser rather than by the caller: a cookie, or no credentials at all on a
 * local server, which trusts whoever reaches it. A request that carries an
 * `Authorization` header and no cookie is exempt on a server that checks that
 * header, because a browser never adds one by itself and the header is then
 * the only thing the request can be signed in by.
 *
 * A request with an `Origin` must come from an allowed origin. A request with
 * a cookie must carry an `Origin`, which every browser sends on these methods.
 * Together with `requireBody`, which only a preflighted request can satisfy
 * from another site, this is what keeps a page elsewhere from acting as the
 * person at the keyboard.
 */
export function checkOrigin(request: Request, policy: OriginPolicy): void {
  const byHeader = request.headers.has('authorization') && !request.headers.has('cookie')
  if (byHeader && policy.authorization !== false) return
  const origin = request.headers.get('origin')
  if (origin !== null && !originAllowed(request, origin, policy))
    throw new HttpError(403, 'forbidden', `Requests from the origin "${origin}" are not allowed.`)
  if (origin === null && request.headers.has('cookie'))
    throw new HttpError(403, 'forbidden', 'A request authenticated by cookie must carry an Origin header.')
}

/**
 * A body a plain HTML form cannot send: JSON, or for an upload a request
 * that carries `Vandra-Upload: 1`. Required on every request with a body, with
 * or without credentials, so the rule has no exceptions to get wrong.
 */
export function requireBody(request: Request, kind: 'json' | 'upload'): void {
  if (kind === 'upload') {
    if (request.headers.get('vandra-upload') !== '1')
      throw new HttpError(
        400,
        'validation',
        'An upload must carry the header Vandra-Upload: 1, which a plain HTML form cannot send.',
      )
    return
  }
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json')
    throw new HttpError(
      415,
      'validation',
      'The request body must be JSON, sent with Content-Type: application/json.',
    )
}
