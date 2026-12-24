/**
 * `@vandracms/auth-oidc`: sign in with any OpenID Connect provider (spec
 * sections 08 and 10).
 *
 * The authorization code flow with `state`, `nonce` and PKCE. The provider is
 * found through discovery, the ID token's signature is checked against the
 * provider's published keys, and its issuer, audience, expiry and nonce are
 * checked before anyone is let in. The flow's secrets live in their own short
 * signed cookie, and the session in core's `sessionCookie`. The provider's
 * tokens are used during the callback only, and nothing secret is stored.
 *
 * ```ts
 * // vandra.config.ts
 * plugins: [
 *   oidcAuth({
 *     issuer: 'https://acme.okta.com',
 *     clientId: process.env.OIDC_CLIENT_ID!,
 *     clientSecret: process.env.OIDC_CLIENT_SECRET!,
 *     secret: process.env.VANDRA_SECRET!,
 *     allow: { domains: ['acme.com'] },
 *   }),
 * ]
 * // schema.ts
 * plugins: [oidcSchema()]   // from '@vandracms/auth-oidc/schema'
 * ```
 */
import {
  type Actor,
  type ActorProfile,
  type Core,
  defineOperation,
  definePlugin,
  type PatchStep,
  type PluginContext,
  pluginActor,
  ROLES_CLAIM,
  type ServerPlugin,
  type StoredDocument,
  s,
  sessionCookie,
  VandraError,
} from '@vandracms/core'
import {
  type Algorithm,
  candidateKeys,
  type DecodedJwt,
  decodeJwt,
  type Jwk,
  SUPPORTED_ALGORITHMS,
  verifySignature,
} from './jwt.js'
import { oidcNames } from './schema.js'

export { SUPPORTED_ALGORITHMS } from './jwt.js'
export { DEFAULT_PROVIDER, oidcNames } from './schema.js'

/** The query parameter the start route reads the page to come back to from. */
export const RETURN_PARAM = 'return'
/** Added to the page the browser comes back to when signing in failed. */
export const ERROR_PARAM = 'vandra-login-error'

/** Why signing in failed, as `vandra-login-error` reports it. */
export type LoginError = 'denied' | 'expired' | 'not_allowed' | 'failed'

/** The claims of the ID token, filled in from the userinfo endpoint. */
export type OidcClaims = Readonly<Record<string, unknown>> & { readonly sub: string }

export interface OidcAllow {
  /** `sub` values, exactly as the provider issues them. */
  subjects?: readonly string[]
  /** Email addresses, without regard to case. Only a verified email counts. */
  emails?: readonly string[]
  /** Email domains, such as `acme.com`. Subdomains do not match. Only a verified email counts. */
  domains?: readonly string[]
  /** Values of the groups claim (`groupsClaim`, default `groups`). */
  groups?: readonly string[]
  /** Anything else. Return `true` to let the person in. `() => true` lets in everyone the provider signs in. */
  check?: (claims: OidcClaims) => boolean | Promise<boolean>
}

export type OidcRoles =
  | {
      /** The claim holding role or group names, such as `groups` or `realm_access.roles`. */
      claim: string
      /** Provider value to Vandra roles. When given, values it does not name give no role. */
      map?: Readonly<Record<string, readonly string[]>>
    }
  | ((claims: OidcClaims) => readonly string[] | Promise<readonly string[]>)

export interface OidcAuthOptions {
  /**
   * The issuer, exactly as the provider names it in its discovery document
   * and ID tokens, such as `https://accounts.google.com`. Discovery is read
   * from `<issuer>/.well-known/openid-configuration`.
   */
  issuer: string
  clientId: string
  /**
   * Leave it out for a public client, which then relies on PKCE alone. Sent
   * with HTTP Basic unless the provider supports only `client_secret_post`.
   */
  clientSecret?: string
  /**
   * Signs the session and `state` cookies: at least 32 characters from the
   * environment. A list rotates it: the first entry signs, all are accepted.
   */
  secret: string | readonly string[]
  /**
   * Who may sign in. Required, with at least one rule: everyone who signs in
   * can do everything under the default access policy. A person passes when
   * any rule matches. Changing it signs everybody out.
   */
  allow: OidcAllow
  /**
   * A short id for this provider, used in its routes (`/auth/<provider>/…`),
   * its actor ids (`<provider>:<sub>`) and its schema half. Defaults to
   * `oidc`. Give each provider its own when there are several.
   */
  provider?: string
  /** Roles for `claims.roles`, read at sign-in, for a role plugin to use. */
  roles?: OidcRoles
  /** The claim `allow.groups` reads. Defaults to `groups`. A dotted path reads a nested claim. */
  groupsClaim?: string
  /** Extra scopes. `openid profile email` are always asked for. */
  scope?: readonly string[]
  /** Extra authorization request parameters, such as `{ prompt: 'select_account' }` or Google's `hd`. */
  authorizationParams?: Readonly<Record<string, string>>
  /** Signature algorithms accepted for ID tokens. Defaults to the provider's list, limited to `SUPPORTED_ALGORITHMS`. */
  algorithms?: readonly Algorithm[]
  /** Read the userinfo endpoint for claims the ID token lacks. Defaults to on when the provider has one. */
  userinfo?: boolean
  /**
   * The callback URL registered with the provider. Defaults to the callback
   * route next to the start route, on the origin the request came in on. Set
   * it behind a proxy that changes the host or the protocol.
   */
  callbackUrl?: string
  /** Where the browser goes after signing in when no `return` was given. Defaults to the Studio, `<mount>/studio`. */
  redirect?: string
  /** How long a session lasts, in seconds. Defaults to 7 days. */
  sessionMaxAge?: number
  /** Leave on. `false` drops `Secure` from the cookies, for http on localhost only. */
  secureCookies?: boolean
  /** PKCE with S256. Defaults to on. */
  pkce?: boolean
  /** Seconds of clock difference allowed when checking token times. Defaults to 60. */
  clockTolerance?: number
  /** The sign-in button's text. Defaults to `Sign in`. */
  label?: string
  /** Used for every call to the provider. For tests. */
  fetch?: typeof fetch
  /** The clock, in milliseconds. For tests. */
  now?: () => number
}

interface StateData {
  /** state */
  s: string
  /** PKCE verifier */
  v: string
  /** nonce */
  o: string
  /** return page */
  r: string
}

interface SessionData {
  /** Provider id. */
  p: string
  /** sub. */
  s: string
  /** Display name. */
  n?: string
  /** Verified email. */
  e?: string
  /** Roles. */
  r?: string[]
  /** Fingerprint of the issuer, client and rules at sign-in. */
  a: string
}

interface Discovery {
  authorization: string
  token: string
  jwks: string
  userinfo?: string
  revocation?: string
  algorithms: Algorithm[]
  authMethod: 'basic' | 'post' | 'none'
  issParameter: boolean
}

interface Person {
  sub: string
  name?: string
  email?: string
  picture?: string
  roles: string[]
}

const TIMEOUT = 10_000
/** How long an answer to "was this person signed out?" is kept, so it is not read on every request. */
const SIGNED_OUT_CACHE_MS = 60_000
const MAX_BODY = 1_000_000
const DISCOVERY_TTL = 60 * 60 * 1000
const JWKS_TTL = 10 * 60 * 1000
const JWKS_REFRESH_GAP = 30 * 1000
const MAX_ROLES = 20
const ROLE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const RESERVED_PARAMS = new Set([
  'client_id',
  'redirect_uri',
  'response_type',
  'response_mode',
  'scope',
  'state',
  'nonce',
  'code_challenge',
  'code_challenge_method',
  'request',
  'request_uri',
])
const encoder = new TextEncoder()

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `oidcAuth: ${message}`)
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)))

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let at = 0; at < a.length; at++) diff |= a.charCodeAt(at) ^ b.charCodeAt(at)
  return diff === 0
}

const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1'

/** An https URL, or http on localhost. Returns `undefined` for anything else. */
function secureUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url))) return undefined
  if (url.username || url.password || url.hash) return undefined
  return url.href
}

function checkUrl(value: string, what: string): string {
  const url = secureUrl(value)
  if (!url)
    invalid(`${what} "${value}" must be an https URL (http only on localhost), with no credentials or #.`)
  return url
}

/** Reads a dotted claim path, such as `realm_access.roles`. */
function claimAt(claims: Record<string, unknown>, path: string): unknown {
  if (Object.hasOwn(claims, path)) return claims[path]
  let value: unknown = claims
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, part))
      return undefined
    value = (value as Record<string, unknown>)[part]
  }
  return value
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? [value]
      : []

function checkStrings(list: readonly string[] | undefined, what: string, test: (value: string) => boolean) {
  if (list === undefined) return []
  if (!Array.isArray(list)) invalid(`allow.${what} must be a list.`)
  for (const item of list)
    if (typeof item !== 'string' || !test(item)) invalid(`"${item}" in allow.${what} is not valid.`)
  return [...list]
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

function checkAllow(allow: OidcAllow | undefined) {
  if (!allow || typeof allow !== 'object')
    invalid(
      '"allow" is required. Name the subjects, emails, domains or groups whose people may sign in, or give a check.',
    )
  const subjects = checkStrings(allow.subjects, 'subjects', (s) => s.length > 0 && s.length <= 255)
  const emails = checkStrings(allow.emails, 'emails', (e) => EMAIL.test(e)).map((e) => e.toLowerCase())
  const domains = checkStrings(allow.domains, 'domains', (d) => DOMAIN.test(d)).map((d) => d.toLowerCase())
  const groups = checkStrings(allow.groups, 'groups', (g) => g.length > 0 && g.length <= 1000)
  if (allow.check !== undefined && typeof allow.check !== 'function')
    invalid('allow.check must be a function.')
  if (!subjects.length && !emails.length && !domains.length && !groups.length && !allow.check)
    invalid(
      '"allow" needs at least one rule. Without one, anyone the provider signs in could edit. To mean that, write check: () => true.',
    )
  return {
    subjects: subjects.sort(),
    emails: emails.sort(),
    domains: domains.sort(),
    groups: groups.sort(),
    check: allow.check,
  }
}

function checkClaimPath(path: unknown, what: string): string {
  if (
    typeof path !== 'string' ||
    !/^[A-Za-z0-9_:/.-]{1,200}$/.test(path) ||
    path.startsWith('.') ||
    path.endsWith('.')
  )
    invalid(`${what} "${String(path)}" is not a claim name.`)
  return path
}

/** The path of the server's mount point, from a request to one of the plugin's routes. */
function mountOf(request: Request, context: PluginContext): string {
  const pathname = new URL(request.url).pathname
  const path = context.path ?? pathname
  return pathname.endsWith(path) ? pathname.slice(0, pathname.length - path.length) : ''
}

/**
 * Where to send the browser back to: a path on this server, or a URL on the
 * same origin. Anything else is dropped, so the route is never an open
 * redirect.
 */
export function safeReturn(value: string | null | undefined, origin: string): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return undefined
  // Backslashes and control characters are read as "/" or dropped by browsers, which turns "/\evil" into "//evil".
  for (let at = 0; at < value.length; at++) {
    const code = value.charCodeAt(at)
    if (code < 0x20 || code === 0x7f || code === 0x5c) return undefined
  }
  if (value.startsWith('/')) return value.startsWith('//') ? undefined : value
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== origin) return undefined
  if (url.username || url.password) return undefined
  return url.href
}

function withError(target: string, error: LoginError): string {
  const hash = target.indexOf('#')
  const base = hash === -1 ? target : target.slice(0, hash)
  const fragment = hash === -1 ? '' : target.slice(hash)
  return `${base}${base.includes('?') ? '&' : '?'}${ERROR_PARAM}=${error}${fragment}`
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status: 303, headers })
}

/** The default policy's limit for actors that carry `claims.types`, such as tokens and preview tokens. */
function withinTypes(actor: Actor, type: string): boolean {
  const types = actor.claims.types
  return Array.isArray(types) ? types.includes(type) : true
}

/** A JSON body of at most 1 MB, or `undefined`. */
async function readJson(response: Response): Promise<unknown> {
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > MAX_BODY || !response.body) return undefined
  // Read in chunks and stop at the limit, so a body without a length cannot fill memory.
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {})
      return undefined
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Sign in with an OpenID Connect provider. List `oidcSchema()` in `schema.ts` too. */
export function oidcAuth(options: OidcAuthOptions): ServerPlugin {
  if (!options || typeof options !== 'object') invalid('options are required.')
  const names = oidcNames(options.provider)
  if (typeof options.issuer !== 'string' || !options.issuer) invalid('"issuer" is required.')
  checkUrl(options.issuer, 'issuer')
  if (/[?#]/.test(options.issuer)) invalid('"issuer" has no query or fragment.')
  const issuer = options.issuer
  if (typeof options.clientId !== 'string' || !options.clientId.trim())
    invalid('"clientId" is required. Read it from the environment.')
  if (
    options.clientSecret !== undefined &&
    (typeof options.clientSecret !== 'string' || !options.clientSecret)
  )
    invalid('"clientSecret" must be a string from the environment, or left out for a public client.')
  const allow = checkAllow(options.allow)
  const groupsClaim = checkClaimPath(options.groupsClaim ?? 'groups', 'groupsClaim')
  const roles = options.roles
  if (roles !== undefined && typeof roles !== 'function') {
    if (!isObject(roles)) invalid('"roles" must be { claim, map } or a function.')
    checkClaimPath(roles.claim, 'roles.claim')
    if (roles.map !== undefined) {
      if (!isObject(roles.map)) invalid('roles.map must map provider values to lists of roles.')
      for (const [from, to] of Object.entries(roles.map))
        if (!Array.isArray(to) || !to.every((role) => typeof role === 'string' && ROLE.test(role)))
          invalid(`roles.map["${from}"] must be a list of role names.`)
    }
  }
  const algorithms = options.algorithms
  if (algorithms !== undefined) {
    if (!Array.isArray(algorithms) || algorithms.length === 0)
      invalid('"algorithms" must be a non-empty list.')
    for (const alg of algorithms)
      if (!(SUPPORTED_ALGORITHMS as readonly string[]).includes(alg))
        invalid(`"${alg}" is not a supported algorithm. Use ${SUPPORTED_ALGORITHMS.join(', ')}.`)
  }
  const scopes = [...new Set(['openid', 'profile', 'email', ...(options.scope ?? [])])]
  for (const scope of scopes)
    if (!/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope)) invalid(`"${scope}" is not a scope.`)
  const extraParams = Object.entries(options.authorizationParams ?? {})
  for (const [key, value] of extraParams) {
    if (RESERVED_PARAMS.has(key)) invalid(`authorizationParams cannot set "${key}": the plugin sets it.`)
    if (typeof value !== 'string') invalid(`authorizationParams.${key} must be a string.`)
  }
  const callbackUrl =
    options.callbackUrl === undefined ? undefined : checkUrl(options.callbackUrl, 'callbackUrl')
  const pkce = options.pkce ?? true
  const secure = options.secureCookies ?? true
  const tolerance = options.clockTolerance ?? 60
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 600)
    invalid('"clockTolerance" must be between 0 and 600 seconds.')
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis)
  const now = options.now ?? Date.now
  const useUserinfo = options.userinfo ?? true

  const START_PATH = `/auth/${names.provider}/start`
  const CALLBACK_PATH = `/auth/${names.provider}/callback`
  const LOGOUT_PATH = `/auth/${names.provider}/logout`
  const ACTOR_PREFIX = `${names.provider}:`

  const sessions = sessionCookie<SessionData>({
    secret: options.secret,
    secure,
    maxAge: options.sessionMaxAge ?? 60 * 60 * 24 * 7,
    now,
  })
  const states = sessionCookie<StateData>({
    secret: options.secret,
    name: secure ? `__Host-vandra_oidc_${names.provider}` : `vandra_oidc_${names.provider}`,
    secure,
    maxAge: 600,
    now,
  })

  let fingerprint: Promise<string> | undefined
  /** Changes when anything that decided who got in, or with which roles, changes. */
  const rulesFingerprint = () => {
    fingerprint ??= sha256(
      JSON.stringify({
        issuer,
        clientId: options.clientId,
        allow: { ...allow, check: allow.check ? String(allow.check) : null },
        groupsClaim,
        roles: typeof roles === 'function' ? String(roles) : (roles ?? null),
      }),
    ).then((bytes) => base64Url(bytes.slice(0, 12)))
    return fingerprint
  }

  const publicOrigin = (request: Request) =>
    callbackUrl ? new URL(callbackUrl).origin : new URL(request.url).origin
  const defaultReturn = (request: Request, context: PluginContext) =>
    options.redirect ?? `${mountOf(request, context)}/studio`
  const callbackFor = (request: Request, context: PluginContext) =>
    callbackUrl ?? `${new URL(request.url).origin}${mountOf(request, context)}${CALLBACK_PATH}`

  function send(url: string, init: RequestInit = {}): Promise<Response> {
    return doFetch(url, {
      ...init,
      headers: { accept: 'application/json', 'user-agent': 'vandra-auth-oidc', ...init.headers },
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'error',
    })
  }

  // --- Discovery and keys ---------------------------------------------------

  let discovery: { value: Promise<Discovery>; at: number } | undefined

  async function discover(): Promise<Discovery> {
    const response = await send(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`)
    const doc = response.ok ? await readJson(response) : undefined
    if (!isObject(doc)) throw new Error('discovery document unavailable')
    // The document must name the configured issuer exactly (OpenID Connect Discovery 4.3).
    if (doc.issuer !== issuer) throw new Error('discovery issuer mismatch')
    const authorization = secureUrl(doc.authorization_endpoint)
    const token = secureUrl(doc.token_endpoint)
    const jwks = secureUrl(doc.jwks_uri)
    if (!authorization || !token || !jwks) throw new Error('discovery endpoints missing or insecure')
    const offered = stringList(doc.id_token_signing_alg_values_supported)
    const pool = (algorithms ?? (offered.length ? offered : ['RS256'])) as string[]
    const usable = pool.filter((alg): alg is Algorithm =>
      (SUPPORTED_ALGORITHMS as readonly string[]).includes(alg),
    )
    if (usable.length === 0) throw new Error('no supported ID token algorithm')
    const methods = stringList(doc.token_endpoint_auth_methods_supported)
    const authMethod: Discovery['authMethod'] =
      options.clientSecret === undefined
        ? 'none'
        : methods.length === 0 || methods.includes('client_secret_basic')
          ? 'basic'
          : methods.includes('client_secret_post')
            ? 'post'
            : 'basic'
    const userinfo = secureUrl(doc.userinfo_endpoint)
    const revocation = secureUrl(doc.revocation_endpoint)
    return {
      authorization,
      token,
      jwks,
      ...(userinfo ? { userinfo } : {}),
      ...(revocation ? { revocation } : {}),
      algorithms: usable,
      authMethod,
      issParameter: doc.authorization_response_iss_parameter_supported === true,
    }
  }

  function getDiscovery(): Promise<Discovery> {
    if (!discovery || now() - discovery.at > DISCOVERY_TTL) {
      const value = discover()
      discovery = { value, at: now() }
      // A failure is not cached: the next sign-in asks again.
      value.catch(() => {
        if (discovery?.value === value) discovery = undefined
      })
    }
    return discovery.value
  }

  let keys: { value: Jwk[]; at: number } | undefined
  let lastKeyFetch = Number.NEGATIVE_INFINITY

  async function fetchKeys(url: string): Promise<Jwk[]> {
    lastKeyFetch = now()
    const response = await send(url)
    const doc = response.ok ? await readJson(response) : undefined
    if (!isObject(doc) || !Array.isArray(doc.keys)) throw new Error('JWKS unavailable')
    const value = doc.keys.filter(isObject) as Jwk[]
    keys = { value, at: now() }
    return value
  }

  /** The keys that could have signed this token. Fetches again once when the key id is new, for key rotation. */
  async function keysFor(jwksUrl: string, alg: Algorithm, kid: string | undefined): Promise<Jwk[]> {
    let held = keys && now() - keys.at <= JWKS_TTL ? keys.value : await fetchKeys(jwksUrl)
    let found = candidateKeys(held, alg, kid)
    if (found.length === 0 && now() - lastKeyFetch > JWKS_REFRESH_GAP) {
      held = await fetchKeys(jwksUrl)
      found = candidateKeys(held, alg, kid)
    }
    return found
  }

  // --- The ID token ---------------------------------------------------------

  /** Checks an ID token as OpenID Connect Core 3.1.3.7 asks. Returns its claims, or `undefined`. */
  async function verifyIdToken(
    token: string,
    config: Discovery,
    nonce: string,
  ): Promise<Record<string, unknown> | undefined> {
    let jwt: DecodedJwt
    try {
      jwt = decodeJwt(token)
    } catch {
      return undefined
    }
    const { header, payload } = jwt
    if (typeof header.alg !== 'string' || !(config.algorithms as string[]).includes(header.alg))
      return undefined
    if (header.crit !== undefined) return undefined
    if (header.kid !== undefined && typeof header.kid !== 'string') return undefined
    const alg = header.alg as Algorithm
    const candidates = await keysFor(config.jwks, alg, header.kid as string | undefined)
    // With no key id, try each key that fits, as long as there are few.
    if (candidates.length === 0 || candidates.length > 5) return undefined
    let verified = false
    for (const key of candidates)
      if (await verifySignature(jwt, alg, key)) {
        verified = true
        break
      }
    if (!verified) return undefined

    if (payload.iss !== issuer) return undefined
    const aud = payload.aud
    const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : []
    if (!audiences.includes(options.clientId)) return undefined
    if (payload.azp !== undefined && payload.azp !== options.clientId) return undefined
    if (audiences.length > 1 && payload.azp === undefined) return undefined
    const seconds = now() / 1000
    if (typeof payload.exp !== 'number' || payload.exp + tolerance <= seconds) return undefined
    if (typeof payload.iat !== 'number' || payload.iat - tolerance > seconds) return undefined
    if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf - tolerance > seconds))
      return undefined
    if (typeof payload.nonce !== 'string' || !sameString(payload.nonce, nonce)) return undefined
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255)
      return undefined
    return payload
  }

  // --- The token endpoint ---------------------------------------------------

  function clientAuth(config: Discovery, body: URLSearchParams): Record<string, string> {
    if (config.authMethod === 'basic') {
      // RFC 6749 2.3.1: each part is form-encoded before joining.
      const user = encodeURIComponent(options.clientId)
      const pass = encodeURIComponent(options.clientSecret!)
      return { authorization: `Basic ${btoa(`${user}:${pass}`)}` }
    }
    body.set('client_id', options.clientId)
    if (config.authMethod === 'post') body.set('client_secret', options.clientSecret!)
    return {}
  }

  async function exchange(
    config: Discovery,
    code: string,
    verifier: string,
    redirectUri: string,
  ): Promise<{ idToken: string; accessToken?: string; refreshToken?: string } | undefined> {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri })
    if (pkce) body.set('code_verifier', verifier)
    const headers = { 'content-type': 'application/x-www-form-urlencoded', ...clientAuth(config, body) }
    const response = await send(config.token, { method: 'POST', headers, body })
    if (!response.ok) return undefined
    const json = await readJson(response)
    if (!isObject(json) || typeof json.id_token !== 'string' || !json.id_token) return undefined
    return {
      idToken: json.id_token,
      ...(typeof json.access_token === 'string' && json.access_token
        ? { accessToken: json.access_token }
        : {}),
      ...(typeof json.refresh_token === 'string' && json.refresh_token
        ? { refreshToken: json.refresh_token }
        : {}),
    }
  }

  /** Drop the provider's tokens once we are done with them (RFC 7009). Failing to is not worth failing the login for. */
  async function revoke(config: Discovery, token: string, hint: string): Promise<void> {
    if (!config.revocation) return
    try {
      const body = new URLSearchParams({ token, token_type_hint: hint })
      const headers = { 'content-type': 'application/x-www-form-urlencoded', ...clientAuth(config, body) }
      await send(config.revocation, { method: 'POST', headers, body })
    } catch {}
  }

  async function readUserinfo(
    config: Discovery,
    accessToken: string,
    sub: string,
  ): Promise<Record<string, unknown>> {
    const response = await send(config.userinfo!, { headers: { authorization: `Bearer ${accessToken}` } })
    // A signed or encrypted userinfo response is not read.
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
      throw new Error('userinfo unavailable')
    const json = await readJson(response)
    // The sub must match the ID token's, or the response belongs to someone else (Core 5.3.2).
    if (!isObject(json) || json.sub !== sub) throw new Error('userinfo sub mismatch')
    return json
  }

  // --- Who gets in ----------------------------------------------------------

  function verifiedEmail(claims: Record<string, unknown>): string | undefined {
    const email = claims.email
    const verified = claims.email_verified === true || claims.email_verified === 'true'
    return verified && typeof email === 'string' && EMAIL.test(email) ? email.toLowerCase() : undefined
  }

  async function allowed(claims: OidcClaims): Promise<boolean> {
    if (allow.subjects.includes(claims.sub)) return true
    const email = verifiedEmail(claims)
    if (email && allow.emails.includes(email)) return true
    if (email && allow.domains.includes(email.slice(email.lastIndexOf('@') + 1))) return true
    if (allow.groups.length) {
      const groups = stringList(claimAt(claims, groupsClaim))
      if (groups.some((group) => allow.groups.includes(group))) return true
    }
    if (allow.check && (await allow.check(claims)) === true) return true
    return false
  }

  async function rolesOf(claims: OidcClaims): Promise<string[]> {
    if (roles === undefined) return []
    let list: readonly unknown[]
    if (typeof roles === 'function') {
      const result = await roles(claims)
      list = Array.isArray(result) ? result : []
    } else {
      const values = stringList(claimAt(claims, roles.claim))
      list = roles.map
        ? values.flatMap((value) => (Object.hasOwn(roles.map!, value) ? roles.map![value]! : []))
        : values
    }
    const out = [
      ...new Set(list.filter((role): role is string => typeof role === 'string' && ROLE.test(role))),
    ]
    return out.slice(0, MAX_ROLES)
  }

  function personOf(claims: OidcClaims, roleList: string[]): Person {
    const text = (value: unknown, max: number) =>
      typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined
    const email = verifiedEmail(claims)
    const name = text(claims.name, 200) ?? text(claims.preferred_username, 200) ?? email
    const picture =
      typeof claims.picture === 'string' && /^https:\/\//.test(claims.picture)
        ? claims.picture.slice(0, 2000)
        : undefined
    return {
      sub: claims.sub,
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(picture ? { picture } : {}),
      roles: roleList,
    }
  }

  const accountId = async (sub: string) => `${names.provider}-${hex((await sha256(sub)).slice(0, 16))}`

  /** Keep the public profile so history can name the person. Written only when it changed. */
  async function saveAccount(core: Core, person: Person): Promise<void> {
    const actor = pluginActor(names.plugin)
    const id = await accountId(person.sub)
    const fields = { sub: person.sub, name: person.name, email: person.email, picture: person.picture }
    const [stored] = await core.store.get([id], { perspective: 'published' })
    if (stored && stored._type !== names.accountType) return
    if (!stored) {
      const document = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
      await core.call('documents.create', { type: names.accountType, id, document }, { actor })
    } else {
      if (stored.sub !== person.sub) return
      const patch: PatchStep[] = Object.entries(fields).flatMap(([key, value]): PatchStep[] =>
        stored[key] === value
          ? []
          : value === undefined
            ? [{ unset: { path: [key] } }]
            : [{ set: { path: [key], value } }],
      )
      if (patch.length === 0) return
      await core.call('documents.patch', { id, patch }, { actor })
    }
    if (core.capabilities.drafts) await core.call('documents.publish', { documents: [{ id }] }, { actor })
  }

  /** When each person was last signed out, as far as this process has read, and when it read it. */
  const signedOutCache = new Map<string, { read: number; at: number | undefined }>()

  /** The time the `signOut` operation last ended this person's sessions, if it ever did. */
  async function signedOutAt(core: Core, sub: string): Promise<number | undefined> {
    const cached = signedOutCache.get(sub)
    if (cached && now() - cached.read < SIGNED_OUT_CACHE_MS) return cached.at
    const [account] = await core.store.get([await accountId(sub)], { perspective: 'published' })
    const stamp =
      account?._type === names.accountType && account.sub === sub && typeof account.signedOutAt === 'string'
        ? Date.parse(account.signedOutAt)
        : Number.NaN
    const at = Number.isNaN(stamp) ? undefined : stamp
    if (signedOutCache.size > 10_000) signedOutCache.clear()
    signedOutCache.set(sub, { read: now(), at })
    return at
  }

  const signOut = defineOperation({
    name: `${names.prefix}.signOut`,
    description: `End every session of one person who signed in through this provider, by their actor id, such as "${ACTOR_PREFIX}<sub>". They are signed out at once on this server and within a minute on others, and can sign in again only if "allow" still lets them. Use it when someone leaves.`,
    input: s.object({
      id: s
        .string()
        .min(ACTOR_PREFIX.length + 1)
        .max(ACTOR_PREFIX.length + 255),
    }),
    output: s.object({ id: s.string(), signedOutAt: s.string() }),
    permission: `${names.prefix}.manage`,
    mutates: true,
    destructive: true,
    idempotent: true,
    async run(ctx, input) {
      if (
        ctx.actor.kind !== 'person' ||
        ctx.actor.claims.token !== undefined ||
        ctx.actor.claims.scope !== undefined
      )
        throw new VandraError(
          'forbidden',
          'Only a person who is signed in can sign someone out. A token cannot.',
        )
      const missing = () =>
        new VandraError('not_found', `Nobody with the id "${input.id}" has signed in here.`, {
          details: { id: input.id },
        })
      if (!input.id.startsWith(ACTOR_PREFIX)) throw missing()
      const sub = input.id.slice(ACTOR_PREFIX.length)
      const [doc] = await ctx.store.get([await accountId(sub)], { perspective: 'published' })
      if (!doc || doc._type !== names.accountType || doc.sub !== sub) throw missing()
      const stamp = ctx.now()
      const next: StoredDocument = { ...doc, signedOutAt: stamp, _updatedAt: stamp, _updatedBy: ctx.actor.id }
      const result = await ctx.write(
        [{ op: 'replace', doc: next, perspective: 'published', ifRev: doc._rev }],
        { actor: ctx.actor.id, operation: ctx.operation },
      )
      if (!result.ok)
        throw new VandraError('conflict', 'The account changed while it was being signed out. Try again.')
      signedOutCache.delete(sub)
      return { id: input.id, signedOutAt: stamp }
    },
  })

  // --- Routes ---------------------------------------------------------------

  async function start(request: Request, context: PluginContext): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response('Use GET.', { status: 405, headers: { allow: 'GET' } })
    const url = new URL(request.url)
    const back =
      safeReturn(url.searchParams.get(RETURN_PARAM), publicOrigin(request)) ?? defaultReturn(request, context)
    let config: Discovery
    try {
      config = await getDiscovery()
    } catch (error) {
      console.error('auth-oidc: could not read the provider', error instanceof Error ? error.message : error)
      return redirect(withError(back, 'failed'))
    }
    const state = random()
    const verifier = random()
    const nonce = random()
    const authorize = new URL(config.authorization)
    for (const [key, value] of extraParams) authorize.searchParams.set(key, value)
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('client_id', options.clientId)
    authorize.searchParams.set('redirect_uri', callbackFor(request, context))
    authorize.searchParams.set('scope', scopes.join(' '))
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('nonce', nonce)
    if (pkce) {
      authorize.searchParams.set('code_challenge', base64Url(await sha256(verifier)))
      authorize.searchParams.set('code_challenge_method', 'S256')
    }
    return redirect(authorize.href, [await states.issue({ s: state, v: verifier, o: nonce, r: back })])
  }

  async function callback(request: Request, context: PluginContext): Promise<Response> {
    if (request.method !== 'GET') return new Response('Use GET.', { status: 405, headers: { allow: 'GET' } })
    const url = new URL(request.url)
    const clearState = states.clear()
    const pending = await states.read(request)
    const data = pending?.data
    const valid =
      isObject(data) &&
      typeof data.s === 'string' &&
      typeof data.v === 'string' &&
      typeof data.o === 'string' &&
      typeof data.r === 'string'
    const back = valid
      ? (safeReturn(data.r, publicOrigin(request)) ?? defaultReturn(request, context))
      : defaultReturn(request, context)
    const fail = (error: LoginError) => redirect(withError(back, error), [clearState])

    if (!valid) return fail('expired')
    const state = url.searchParams.get('state')
    if (!state || !sameString(state, data.s)) return fail('expired')

    let config: Discovery
    try {
      config = await getDiscovery()
    } catch {
      return fail('failed')
    }
    // RFC 9207: a response that names an issuer must name ours, and must name one if the provider says it will.
    const iss = url.searchParams.get('iss')
    if (iss !== null ? iss !== issuer : config.issParameter) return fail('failed')
    const error = url.searchParams.get('error')
    if (error !== null) return fail(error === 'access_denied' ? 'denied' : 'failed')
    const code = url.searchParams.get('code')
    if (!code || code.length > 2048) return fail('failed')

    let tokens: Awaited<ReturnType<typeof exchange>>
    try {
      tokens = await exchange(config, code, data.v, callbackFor(request, context))
      if (!tokens) return fail('failed')
      const idClaims = await verifyIdToken(tokens.idToken, config, data.o)
      if (!idClaims) return fail('failed')
      let claims = idClaims as OidcClaims
      if (useUserinfo && config.userinfo && tokens.accessToken) {
        const extra = await readUserinfo(config, tokens.accessToken, claims.sub)
        // The ID token's claims win: they are signed.
        claims = { ...extra, ...idClaims } as OidcClaims
      }
      if (!(await allowed(claims))) return fail('not_allowed')
      const person = personOf(claims, await rolesOf(claims))
      try {
        await saveAccount(context.core, person)
      } catch (error) {
        // Names in history are decoration: a failed write must not stop the sign-in.
        console.error(
          'auth-oidc: could not store the account',
          error instanceof Error ? error.message : error,
        )
      }
      const session = await sessions.issue({
        p: names.provider,
        s: person.sub,
        ...(person.name ? { n: person.name } : {}),
        ...(person.email ? { e: person.email } : {}),
        ...(person.roles.length ? { r: person.roles } : {}),
        a: await rulesFingerprint(),
      })
      return redirect(back, [clearState, session])
    } catch {
      return fail('failed')
    } finally {
      if (tokens?.accessToken) await revoke(config, tokens.accessToken, 'access_token')
      if (tokens?.refreshToken) await revoke(config, tokens.refreshToken, 'refresh_token')
    }
  }

  async function logout(request: Request): Promise<Response> {
    if (request.method !== 'POST')
      return new Response('Use POST.', { status: 405, headers: { allow: 'POST' } })
    const origin = request.headers.get('origin')
    if (origin !== null && origin !== new URL(request.url).origin && origin !== publicOrigin(request))
      return new Response('Cross-origin sign-out is not allowed.', { status: 403 })
    return new Response(null, {
      status: 204,
      headers: { 'set-cookie': sessions.clear(), 'cache-control': 'no-store' },
    })
  }

  const own = (actor: Actor) => actor.id === pluginActor(names.plugin).id

  return definePlugin({
    name: names.plugin,
    prefix: names.prefix,
    schema: { import: names.schemaImport },
    operations: [signOut],
    auth: {
      login: { label: options.label ?? 'Sign in', start: START_PATH, logout: LOGOUT_PATH },
      routes: { [START_PATH]: start, [CALLBACK_PATH]: callback, [LOGOUT_PATH]: logout },
      async authenticate(request, context): Promise<Actor | null> {
        const session = await sessions.read(request)
        const data = session?.data
        // Another provider's session, sharing the cookie, is not ours to read.
        if (!session || !isObject(data) || data.p !== names.provider) return null
        if (typeof data.s !== 'string' || !data.s || data.s.length > 255) return null
        // A session from before the rules changed is no session.
        if (typeof data.a !== 'string' || !sameString(data.a, await rulesFingerprint())) return null
        // Nor is one from before the person was signed out with the `signOut` operation.
        const ended = await signedOutAt(context.core, data.s)
        if (ended !== undefined && Date.parse(session.issuedAt) <= ended) return null
        const roleList = Array.isArray(data.r) ? data.r.filter((role) => typeof role === 'string') : []
        return {
          id: `${ACTOR_PREFIX}${data.s}`,
          kind: 'person',
          name: typeof data.n === 'string' ? data.n : typeof data.e === 'string' ? data.e : data.s,
          claims: {
            oidc: {
              provider: names.provider,
              issuer,
              sub: data.s,
              ...(typeof data.e === 'string' ? { email: data.e } : {}),
            },
            ...(roleList.length ? { [ROLES_CLAIM]: roleList } : {}),
          },
        }
      },
      async resolveActors(ids, context): Promise<ActorProfile[]> {
        const wanted = ids.filter(
          (id) =>
            id.startsWith(ACTOR_PREFIX) &&
            id.length > ACTOR_PREFIX.length &&
            id.length <= ACTOR_PREFIX.length + 255,
        )
        if (wanted.length === 0) return []
        const docIds = await Promise.all(wanted.map((id) => accountId(id.slice(ACTOR_PREFIX.length))))
        const docs = await context.core.store.get(docIds, { perspective: 'published' })
        return docs.flatMap((doc) =>
          doc && doc._type === names.accountType && typeof doc.sub === 'string'
            ? [
                {
                  id: `${ACTOR_PREFIX}${doc.sub}`,
                  name:
                    typeof doc.name === 'string'
                      ? doc.name
                      : typeof doc.email === 'string'
                        ? doc.email
                        : doc.sub,
                  ...(typeof doc.picture === 'string' ? { avatarUrl: doc.picture } : {}),
                },
              ]
            : [],
        )
      },
    },
    access: {
      // Account documents are the plugin's alone. A plugin's rules take the
      // place of the default policy's, so its type limit is kept here too.
      read: (actor, type) => (type === names.accountType ? own(actor) : withinTypes(actor, type)),
      write: (actor, _operation, doc) =>
        doc.type === names.accountType ? own(actor) : withinTypes(actor, doc.type),
    },
  })
}
