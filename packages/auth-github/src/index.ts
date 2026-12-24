/**
 * `@vandracms/auth-github`: sign in with GitHub (spec sections 08 and 10).
 *
 * The OAuth web flow with `state` and PKCE. The `state` lives in its own
 * short signed cookie, and the session in core's `sessionCookie`. GitHub's
 * access token is used during the callback only, to read the profile and
 * check `allow`, and is then revoked. Nothing secret is stored.
 *
 * ```ts
 * // vandra.config.ts
 * plugins: [
 *   githubAuth({
 *     clientId: process.env.GITHUB_CLIENT_ID!,
 *     clientSecret: process.env.GITHUB_CLIENT_SECRET!,
 *     secret: process.env.VANDRA_SECRET!,
 *     allow: { orgs: ['acme'] },
 *   }),
 * ]
 * // schema.ts
 * plugins: [githubSchema()]   // from '@vandracms/auth-github/schema'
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
  type ServerPlugin,
  type StoredDocument,
  s,
  sessionCookie,
  VandraError,
} from '@vandracms/core'
import { ACCOUNT_TYPE, PLUGIN_NAME, PREFIX, SCHEMA_IMPORT } from './schema.js'

export { ACCOUNT_TYPE } from './schema.js'

export const START_PATH = '/auth/github/start'
export const CALLBACK_PATH = '/auth/github/callback'
export const LOGOUT_PATH = '/auth/github/logout'
/** The query parameter the start route reads the page to come back to from. */
export const RETURN_PARAM = 'return'
/** Added to the page the browser comes back to when signing in failed. */
export const ERROR_PARAM = 'vandra-login-error'
export const ACTOR_PREFIX = 'github:'
/** Ending one person's sessions. Held by people, never by a token. */
export const MANAGE_ACCOUNTS = 'authGithub.manage'
/** How long an answer to "was this person signed out?" is kept, so it is not read on every request. */
const SIGNED_OUT_CACHE_MS = 60_000

/** Why signing in failed, as `vandra-login-error` reports it. */
export type LoginError = 'denied' | 'expired' | 'not_allowed' | 'failed'

export interface GithubAllow {
  /** GitHub logins, matched without regard to case. */
  users?: readonly string[]
  /** Organisations the person is an active member of. Asks for the `read:org` scope. */
  orgs?: readonly string[]
  /** Teams as `org/team-slug`. Asks for the `read:org` scope. */
  teams?: readonly string[]
  /**
   * `owner/name` of a repository the person can push to. For a private
   * repository an OAuth app needs the `repo` scope: add it to `scope`.
   */
  repository?: string
}

export interface GithubAuthOptions {
  clientId: string
  clientSecret: string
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
  allow: GithubAllow
  /** Extra OAuth scopes. `read:user` is always asked for, and `read:org` when `orgs` or `teams` are set. */
  scope?: readonly string[]
  /**
   * The callback URL registered with the OAuth app. Defaults to the callback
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
  /** PKCE with S256. Defaults to on. Turn off for a GitHub Enterprise Server that does not support it. */
  pkce?: boolean
  /** The sign-in button's text. */
  label?: string
  /** For GitHub Enterprise Server. Default `https://github.com` and `https://api.github.com`. */
  github?: { url?: string; apiUrl?: string }
  /** Used for every call to GitHub. For tests. */
  fetch?: typeof fetch
  /** The clock, in milliseconds. For tests. */
  now?: () => number
}

interface StateData {
  s: string
  v: string
  r: string
}

interface SessionData {
  /** GitHub user id. */
  u: number
  /** Login. */
  l: string
  /** Display name. */
  n?: string
  /** Fingerprint of `allow` at sign-in. */
  a: string
}

interface GithubUser {
  id: number
  login: string
  name?: string
  avatarUrl?: string
}

const TIMEOUT = 10_000
const encoder = new TextEncoder()

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `githubAuth: ${message}`)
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

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let at = 0; at < a.length; at++) diff |= a.charCodeAt(at) ^ b.charCodeAt(at)
  return diff === 0
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/

function checkAllow(allow: GithubAllow | undefined): GithubAllow {
  if (!allow || typeof allow !== 'object')
    invalid('"allow" is required. Name the users, orgs, teams or repository whose people may sign in.')
  const users = [...(allow.users ?? [])]
  const orgs = [...(allow.orgs ?? [])]
  const teams = [...(allow.teams ?? [])]
  for (const user of users) if (!NAME.test(user)) invalid(`"${user}" in allow.users is not a GitHub login.`)
  for (const org of orgs) if (!NAME.test(org)) invalid(`"${org}" in allow.orgs is not a GitHub organisation.`)
  for (const team of teams) {
    const [org, slug, extra] = team.split('/')
    if (!org || !slug || extra !== undefined || !NAME.test(org) || !/^[A-Za-z0-9_.-]{1,100}$/.test(slug))
      invalid(`"${team}" in allow.teams must be "org/team-slug".`)
  }
  if (allow.repository !== undefined) {
    const [owner, name, extra] = allow.repository.split('/')
    if (
      !owner ||
      !name ||
      extra !== undefined ||
      !NAME.test(owner) ||
      !REPO_NAME.test(name) ||
      name === '.' ||
      name === '..'
    )
      invalid(`allow.repository "${allow.repository}" must be "owner/name".`)
  }
  if (!users.length && !orgs.length && !teams.length && allow.repository === undefined)
    invalid('"allow" needs at least one rule. Without one, any GitHub account could sign in and edit.')
  return {
    users: users.map((user) => user.toLowerCase()).sort(),
    orgs: orgs.map((org) => org.toLowerCase()).sort(),
    teams: teams.map((team) => team.toLowerCase()).sort(),
    ...(allow.repository !== undefined ? { repository: allow.repository.toLowerCase() } : {}),
  }
}

function trimSlash(url: string, what: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    invalid(`${what} "${url}" is not a URL.`)
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1')
    invalid(`${what} must use https.`)
  return parsed.href.replace(/\/+$/, '')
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

/** The GitHub login. List `githubSchema()` in `schema.ts` too. */
export function githubAuth(options: GithubAuthOptions): ServerPlugin {
  if (!options || typeof options.clientId !== 'string' || !options.clientId.trim())
    invalid('"clientId" is required. Read it from the environment.')
  if (typeof options.clientSecret !== 'string' || !options.clientSecret.trim())
    invalid('"clientSecret" is required. Read it from the environment.')
  const allow = checkAllow(options.allow)
  const webUrl = trimSlash(options.github?.url ?? 'https://github.com', 'github.url')
  const apiUrl = trimSlash(options.github?.apiUrl ?? 'https://api.github.com', 'github.apiUrl')
  const callbackUrl =
    options.callbackUrl === undefined ? undefined : trimSlash(options.callbackUrl, 'callbackUrl')
  const pkce = options.pkce ?? true
  const secure = options.secureCookies ?? true
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis)
  const now = options.now ?? Date.now
  const scopes = [
    ...new Set([
      'read:user',
      ...(allow.orgs!.length || allow.teams!.length ? ['read:org'] : []),
      ...(options.scope ?? []),
    ]),
  ]
  for (const scope of scopes) if (!/^[a-z:_]+$/.test(scope)) invalid(`"${scope}" is not an OAuth scope.`)

  const sessions = sessionCookie<SessionData>({
    secret: options.secret,
    secure,
    maxAge: options.sessionMaxAge ?? 60 * 60 * 24 * 7,
    now,
  })
  const states = sessionCookie<StateData>({
    secret: options.secret,
    name: secure ? '__Host-vandra_oauth_github' : 'vandra_oauth_github',
    secure,
    maxAge: 600,
    now,
  })
  let fingerprint: Promise<string> | undefined
  const allowFingerprint = () => {
    fingerprint ??= sha256(JSON.stringify(allow)).then((bytes) => base64Url(bytes.slice(0, 12)))
    return fingerprint
  }

  const publicOrigin = (request: Request) =>
    callbackUrl ? new URL(callbackUrl).origin : new URL(request.url).origin
  const defaultReturn = (request: Request, context: PluginContext) =>
    options.redirect ?? `${mountOf(request, context)}/studio`
  const callbackFor = (request: Request, context: PluginContext) =>
    callbackUrl ?? `${new URL(request.url).origin}${mountOf(request, context)}${CALLBACK_PATH}`

  async function github(path: string, token: string): Promise<{ status: number; body: unknown }> {
    const response = await doFetch(`${apiUrl}${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'vandra-auth-github',
      },
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'error',
    })
    const body = response.status === 204 ? null : await response.json().catch(() => null)
    return { status: response.status, body }
  }

  async function exchange(code: string, verifier: string, redirectUri: string): Promise<string | undefined> {
    const body = new URLSearchParams({
      client_id: options.clientId,
      client_secret: options.clientSecret,
      code,
      redirect_uri: redirectUri,
      ...(pkce ? { code_verifier: verifier } : {}),
    })
    const response = await doFetch(`${webUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'vandra-auth-github',
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT),
      redirect: 'error',
    })
    if (!response.ok) return undefined
    const json = (await response.json().catch(() => null)) as { access_token?: unknown } | null
    return typeof json?.access_token === 'string' && json.access_token ? json.access_token : undefined
  }

  /** Drop GitHub's token once we are done with it. Failing to is not worth failing the login for. */
  async function revoke(token: string): Promise<void> {
    try {
      await doFetch(`${apiUrl}/applications/${encodeURIComponent(options.clientId)}/token`, {
        method: 'DELETE',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
          'content-type': 'application/json',
          'user-agent': 'vandra-auth-github',
        },
        body: JSON.stringify({ access_token: token }),
        signal: AbortSignal.timeout(TIMEOUT),
        redirect: 'error',
      })
    } catch {}
  }

  async function readUser(token: string): Promise<GithubUser | undefined> {
    const { status, body } = await github('/user', token)
    const user = body as { id?: unknown; login?: unknown; name?: unknown; avatar_url?: unknown } | null
    if (status !== 200 || !user) return undefined
    if (!Number.isSafeInteger(user.id) || (user.id as number) <= 0) return undefined
    if (typeof user.login !== 'string' || !NAME.test(user.login)) return undefined
    return {
      id: user.id as number,
      login: user.login,
      ...(typeof user.name === 'string' && user.name.trim() ? { name: user.name.trim().slice(0, 200) } : {}),
      ...(typeof user.avatar_url === 'string' && /^https:\/\//.test(user.avatar_url)
        ? { avatarUrl: user.avatar_url.slice(0, 2000) }
        : {}),
    }
  }

  async function allowed(user: GithubUser, token: string): Promise<boolean> {
    const login = user.login.toLowerCase()
    if (allow.users!.includes(login)) return true
    const active = (result: { status: number; body: unknown }) =>
      result.status === 200 && (result.body as { state?: unknown } | null)?.state === 'active'
    for (const org of allow.orgs!)
      if (active(await github(`/user/memberships/orgs/${encodeURIComponent(org)}`, token))) return true
    for (const team of allow.teams!) {
      const [org, slug] = team.split('/') as [string, string]
      const path = `/orgs/${encodeURIComponent(org)}/teams/${encodeURIComponent(slug)}/memberships/${encodeURIComponent(user.login)}`
      if (active(await github(path, token))) return true
    }
    if (allow.repository !== undefined) {
      const [owner, name] = allow.repository.split('/') as [string, string]
      const { status, body } = await github(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
        token,
      )
      const permissions = (body as { permissions?: Record<string, unknown> } | null)?.permissions
      if (
        status === 200 &&
        (permissions?.push === true || permissions?.maintain === true || permissions?.admin === true)
      )
        return true
    }
    return false
  }

  /** Keep the public profile so history can name the person. Written only when it changed. */
  async function saveAccount(core: Core, user: GithubUser): Promise<void> {
    const actor = pluginActor(PLUGIN_NAME)
    const id = `github-${user.id}`
    const fields = { githubId: user.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl }
    const [stored] = await core.store.get([id], { perspective: 'published' })
    if (stored && stored._type !== ACCOUNT_TYPE) return
    if (!stored) {
      const document = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
      await core.call('documents.create', { type: ACCOUNT_TYPE, id, document }, { actor })
    } else {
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
  const signedOutCache = new Map<number, { read: number; at: number | undefined }>()

  /** The time `authGithub.signOut` last ended this person's sessions, if it ever did. */
  async function signedOutAt(core: Core, userId: number): Promise<number | undefined> {
    const cached = signedOutCache.get(userId)
    if (cached && now() - cached.read < SIGNED_OUT_CACHE_MS) return cached.at
    const [account] = await core.store.get([`github-${userId}`], { perspective: 'published' })
    const stamp =
      account?._type === ACCOUNT_TYPE && typeof account.signedOutAt === 'string'
        ? Date.parse(account.signedOutAt)
        : Number.NaN
    const at = Number.isNaN(stamp) ? undefined : stamp
    if (signedOutCache.size > 10_000) signedOutCache.clear()
    signedOutCache.set(userId, { read: now(), at })
    return at
  }

  const signOut = defineOperation({
    name: 'authGithub.signOut',
    description:
      'End every session of one person who signed in with GitHub, by their actor id, such as "github:1234". They are signed out at once on this server and within a minute on others, and can sign in again only if "allow" still lets them. Use it when someone leaves.',
    input: s.object({ id: s.string().pattern(/^github:[1-9][0-9]{0,15}$/) }),
    output: s.object({ id: s.string(), signedOutAt: s.string() }),
    permission: MANAGE_ACCOUNTS,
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
      const userId = Number(input.id.slice(ACTOR_PREFIX.length))
      const [doc] = await ctx.store.get([`github-${userId}`], { perspective: 'published' })
      if (!doc || doc._type !== ACCOUNT_TYPE)
        throw new VandraError('not_found', `Nobody with the id "${input.id}" has signed in here.`, {
          details: { id: input.id },
        })
      const stamp = ctx.now()
      const next: StoredDocument = { ...doc, signedOutAt: stamp, _updatedAt: stamp, _updatedBy: ctx.actor.id }
      const result = await ctx.write(
        [{ op: 'replace', doc: next, perspective: 'published', ifRev: doc._rev }],
        { actor: ctx.actor.id, operation: ctx.operation },
      )
      if (!result.ok)
        throw new VandraError('conflict', 'The account changed while it was being signed out. Try again.')
      signedOutCache.delete(userId)
      return { id: input.id, signedOutAt: stamp }
    },
  })

  async function start(request: Request, context: PluginContext): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response('Use GET.', { status: 405, headers: { allow: 'GET' } })
    const url = new URL(request.url)
    const back =
      safeReturn(url.searchParams.get(RETURN_PARAM), publicOrigin(request)) ?? defaultReturn(request, context)
    const state = random()
    const verifier = random()
    const authorize = new URL(`${webUrl}/login/oauth/authorize`)
    authorize.searchParams.set('client_id', options.clientId)
    authorize.searchParams.set('redirect_uri', callbackFor(request, context))
    authorize.searchParams.set('scope', scopes.join(' '))
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('allow_signup', 'false')
    if (pkce) {
      authorize.searchParams.set('code_challenge', base64Url(await sha256(verifier)))
      authorize.searchParams.set('code_challenge_method', 'S256')
    }
    return redirect(authorize.href, [await states.issue({ s: state, v: verifier, r: back })])
  }

  async function callback(request: Request, context: PluginContext): Promise<Response> {
    if (request.method !== 'GET') return new Response('Use GET.', { status: 405, headers: { allow: 'GET' } })
    const url = new URL(request.url)
    const clearState = states.clear()
    const pending = await states.read(request)
    const data = pending?.data
    const valid =
      data && typeof data.s === 'string' && typeof data.v === 'string' && typeof data.r === 'string'
    const back = valid
      ? (safeReturn(data.r, publicOrigin(request)) ?? defaultReturn(request, context))
      : defaultReturn(request, context)
    const fail = (error: LoginError) => redirect(withError(back, error), [clearState])

    if (!valid) return fail('expired')
    const state = url.searchParams.get('state')
    if (!state || !sameString(state, data.s)) return fail('expired')
    if (url.searchParams.get('error') === 'access_denied') return fail('denied')
    const code = url.searchParams.get('code')
    if (!code || code.length > 512) return fail('failed')

    let token: string | undefined
    try {
      token = await exchange(code, data.v, callbackFor(request, context))
      if (!token) return fail('failed')
      const user = await readUser(token)
      if (!user) return fail('failed')
      if (!(await allowed(user, token))) return fail('not_allowed')
      try {
        await saveAccount(context.core, user)
      } catch (error) {
        // Names in history are decoration: a failed write must not stop the sign-in.
        console.error(
          'auth-github: could not store the account',
          error instanceof Error ? error.message : error,
        )
      }
      const session = await sessions.issue({
        u: user.id,
        l: user.login,
        ...(user.name ? { n: user.name } : {}),
        a: await allowFingerprint(),
      })
      return redirect(back, [clearState, session])
    } catch {
      return fail('failed')
    } finally {
      if (token) await revoke(token)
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

  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    schema: { import: SCHEMA_IMPORT },
    operations: [signOut],
    auth: {
      login: { label: options.label ?? 'Sign in with GitHub', start: START_PATH, logout: LOGOUT_PATH },
      routes: { [START_PATH]: start, [CALLBACK_PATH]: callback, [LOGOUT_PATH]: logout },
      async authenticate(request, context): Promise<Actor | null> {
        const session = await sessions.read(request)
        const data = session?.data
        if (!session || !data || !Number.isSafeInteger(data.u) || typeof data.l !== 'string') return null
        // A session from before `allow` changed is no session.
        if (typeof data.a !== 'string' || !sameString(data.a, await allowFingerprint())) return null
        // Nor is one from before the person was signed out with `authGithub.signOut`.
        const ended = await signedOutAt(context.core, data.u)
        if (ended !== undefined && Date.parse(session.issuedAt) <= ended) return null
        return {
          id: `${ACTOR_PREFIX}${data.u}`,
          kind: 'person',
          name: typeof data.n === 'string' ? data.n : data.l,
          claims: { github: { login: data.l } },
        }
      },
      async resolveActors(ids, context): Promise<ActorProfile[]> {
        const wanted = ids.filter((id) => /^github:[1-9][0-9]{0,15}$/.test(id))
        if (wanted.length === 0) return []
        const docs = await context.core.store.get(
          wanted.map((id) => `github-${id.slice(ACTOR_PREFIX.length)}`),
          { perspective: 'published' },
        )
        return docs.flatMap((doc) =>
          doc && doc._type === ACCOUNT_TYPE && typeof doc.githubId === 'number'
            ? [
                {
                  id: `${ACTOR_PREFIX}${doc.githubId}`,
                  name: typeof doc.name === 'string' ? doc.name : String(doc.login),
                  ...(typeof doc.avatarUrl === 'string' ? { avatarUrl: doc.avatarUrl } : {}),
                },
              ]
            : [],
        )
      },
    },
    access: {
      // Account documents are the plugin's alone. A plugin's rules take the
      // place of the default policy's, so its type limit is kept here too.
      read: (actor, type) =>
        type === ACCOUNT_TYPE ? actor.id === pluginActor(PLUGIN_NAME).id : withinTypes(actor, type),
      write: (actor, _operation, doc) =>
        doc.type === ACCOUNT_TYPE ? actor.id === pluginActor(PLUGIN_NAME).id : withinTypes(actor, doc.type),
    },
  })
}
