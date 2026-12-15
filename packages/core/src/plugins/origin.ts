/**
 * The Origin rule for a request a browser could send on its own with the
 * person's cookie (spec section 10, "Security baseline"). The server applies
 * it to operations, and the plugin host to every plugin route, so a route
 * that writes on a cookie session cannot forget it.
 */
import { VandraError } from '../errors.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The request's own origin, as the browser would write it in `Origin`. */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url)
  const host = request.headers.get('host')
  return host ? `${url.protocol}//${host}` : url.origin
}

/**
 * Throws `forbidden` when a request that changes something rides on a cookie
 * and does not come from the server's own origin or one listed in `origins`.
 * Requests with an `Authorization` header, which a browser never adds by
 * itself, and requests without a cookie, such as a webhook sent by another
 * server, pass.
 */
export function checkCookieOrigin(request: Request, origins: readonly string[]): void {
  if (SAFE_METHODS.has(request.method)) return
  if (request.headers.has('authorization') || !request.headers.has('cookie')) return
  const origin = request.headers.get('origin')
  if (origin === null)
    throw new VandraError('forbidden', 'A request authenticated by cookie must carry an Origin header.')
  if (origin !== requestOrigin(request) && !origins.includes(origin))
    throw new VandraError('forbidden', `Requests from the origin "${origin}" are not allowed.`)
}
