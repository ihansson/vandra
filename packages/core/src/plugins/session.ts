/**
 * Signed session cookies for auth plugins (spec section 08). Core ships no
 * login, but every login that works in a browser needs a cookie it can trust,
 * so plugin authors get one helper instead of each writing their own.
 *
 * The cookie holds the session itself, signed with HMAC-SHA256. It is not
 * encrypted: put ids in it, not secrets. Nothing is stored on the server, so
 * a session ends when it expires, when its cookie is cleared, or when the
 * plugin stops accepting what it holds (see the README).
 *
 * Only Web Crypto is used, so this runs on Node, Deno, Bun and Workers.
 */
import { VandraError } from '../errors.js'
import { createSigner } from './signing.js'

/** Browsers drop a cookie whose name and value pass 4096 bytes. */
const MAX_COOKIE_VALUE = 3800
const DEFAULT_MAX_AGE = 60 * 60 * 24 * 14

export interface SessionCookieOptions {
  /**
   * The signing secret, at least 32 characters, from the environment. A list
   * rotates it: the first entry signs and every entry is accepted.
   */
  secret: string | readonly string[]
  /**
   * The cookie's name. Defaults to `__Host-vandra_session`, or
   * `vandra_session` when `secure` is off or `path` is not `/`. Give each
   * purpose its own name, such as a second cookie for an OAuth `state`.
   */
  name?: string
  /** How long a session lasts, in seconds. Defaults to 14 days. */
  maxAge?: number
  /** Defaults to `/`. */
  path?: string
  /**
   * Leave on. `false` drops the `Secure` attribute, for trying a login over
   * plain http on localhost in a browser that refuses `Secure` cookies there.
   */
  secure?: boolean
  /** The clock, in milliseconds. For tests. */
  now?: () => number
}

export interface Session<T> {
  data: T
  /** ISO times. */
  issuedAt: string
  expiresAt: string
}

export interface SessionCookie<T> {
  /** The cookie's name. */
  readonly name: string
  /**
   * The `Set-Cookie` header value that starts a session holding `data`, which
   * must be JSON. `maxAge` overrides the option for this one cookie.
   */
  issue(data: T, opts?: { maxAge?: number }): Promise<string>
  /**
   * The session a request carries, or `null` when it has none, the signature
   * is wrong or it has expired. It never throws for a bad cookie, so an
   * expired login is an anonymous request and not a failed one.
   */
  read(request: Request): Promise<Session<T> | null>
  /** The `Set-Cookie` header value that ends the session in the browser. */
  clear(): string
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `sessionCookie: ${message}`)
}

/** Every value a request carries for the cookie `name`. */
function cookieValues(request: Request, name: string): string[] {
  const header = request.headers.get('cookie')
  if (!header) return []
  const values: string[] = []
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at === -1) continue
    if (part.slice(0, at).trim() === name) values.push(part.slice(at + 1).trim())
  }
  return values
}

/**
 * A signed session cookie. The cookie is `HttpOnly`, `Secure` and
 * `SameSite=Lax`, so page script cannot read it and another site cannot send
 * it with a form post. The server applies the cookie request rules of spec
 * section 10 to every request that carries a cookie.
 *
 * ```ts
 * const sessions = sessionCookie<{ id: string }>({ secret: process.env.VANDRA_SECRET! })
 * // in the login callback route
 * return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': await sessions.issue({ id }) } })
 * // in authenticate
 * const session = await sessions.read(request)
 * ```
 */
export function sessionCookie<T = unknown>(options: SessionCookieOptions): SessionCookie<T> {
  const signer = createSigner(options.secret, 'sessionCookie: "secret"')

  const secure = options.secure ?? true
  const path = options.path ?? '/'
  if (!path.startsWith('/') || /[;,\s]/.test(path)) invalid(`"${path}" is not a cookie path.`)
  // `__Host-` makes the browser refuse the cookie unless it came from this exact host over https.
  const name = options.name ?? (secure && path === '/' ? '__Host-vandra_session' : 'vandra_session')
  if (!/^[A-Za-z0-9_-]+$/.test(name))
    invalid(`"${name}" is not a cookie name. Use letters, digits, "-" and "_".`)
  if (name.startsWith('__Host-') && (!secure || path !== '/'))
    invalid(`a cookie named "${name}" must be Secure with the path "/".`)
  if (name.startsWith('__Secure-') && !secure) invalid(`a cookie named "${name}" must be Secure.`)
  const defaultMaxAge = options.maxAge ?? DEFAULT_MAX_AGE
  const checkMaxAge = (maxAge: number) => {
    if (!Number.isInteger(maxAge) || maxAge <= 0)
      invalid('"maxAge" must be a whole number of seconds above 0.')
    return maxAge
  }
  checkMaxAge(defaultMaxAge)
  const now = options.now ?? Date.now

  const attributes = `Path=${path}; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Lax`

  return {
    name,
    async issue(data, opts = {}) {
      const maxAge = checkMaxAge(opts.maxAge ?? defaultMaxAge)
      const issued = Math.floor(now() / 1000)
      let value: string | undefined
      try {
        // The cookie's name is signed with the value, so one purpose's cookie is not accepted as another's.
        if (data !== undefined) value = await signer.sign(name, { d: data, i: issued, e: issued + maxAge })
      } catch {}
      if (value === undefined) invalid('the session data must be JSON.')
      if (value.length > MAX_COOKIE_VALUE)
        invalid('the session data is too large for a cookie. Keep ids in it and look the rest up.')
      return `${name}=${value}; Max-Age=${maxAge}; ${attributes}`
    },
    async read(request) {
      for (const value of cookieValues(request, name)) {
        if (value.length > MAX_COOKIE_VALUE) continue
        const body = (await signer.verify(name, value)) as
          | { d?: unknown; i?: unknown; e?: unknown }
          | undefined
        if (typeof body !== 'object' || body === null) continue
        if (typeof body.i !== 'number' || typeof body.e !== 'number') continue
        if (body.e * 1000 <= now()) continue
        return {
          data: body.d as T,
          issuedAt: new Date(body.i * 1000).toISOString(),
          expiresAt: new Date(body.e * 1000).toISOString(),
        }
      }
      return null
    },
    clear() {
      return `${name}=; Max-Age=0; ${attributes}`
    },
  }
}
