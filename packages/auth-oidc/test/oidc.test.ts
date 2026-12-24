import { actorRoles, createHost, defineSchema, defineType, f, type Host } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { type OidcAuthOptions, oidcAuth, safeReturn } from '../src/index.js'
import { oidcSchema } from '../src/schema.js'
import { type FakeOidcOptions, fakeOidc } from './fake-oidc.js'

const ORIGIN = 'https://cms.example.com'
const ISSUER = 'https://idp.example.com'
const SECRET = 'a-test-secret-that-is-long-enough-1234'

async function setup(
  overrides: Partial<OidcAuthOptions> = {},
  {
    basePath = '',
    drafts = true,
    provider: providerOptions = {},
  }: { basePath?: string; drafts?: boolean; provider?: Partial<FakeOidcOptions> } = {},
) {
  let clock = Date.parse('2026-12-15T12:00:00.000Z')
  const now = () => clock
  const idp = await fakeOidc({
    issuer: ISSUER,
    clientId: 'client-1',
    clientSecret: 'client-secret-1',
    now,
    ...providerOptions,
  })
  idp.add({
    sub: 'ada-1',
    name: 'Ada Lovelace',
    email: 'Ada@Acme.com',
    email_verified: true,
    picture: 'https://pics.test/ada',
    groups: ['editors', 'staff'],
  })
  idp.add({
    sub: 'grace-2',
    name: 'Grace',
    email: 'grace@acme.com',
    email_verified: false,
    groups: ['staff'],
  })
  idp.add({ sub: 'mallory-3', email: 'mallory@evil.example', email_verified: true })
  idp.add({ sub: 'auth0|weird/sub id', name: 'Odd', email: 'odd@acme.com', email_verified: 'true' })
  const provider = overrides.provider
  const plugin = oidcAuth({
    issuer: ISSUER,
    clientId: 'client-1',
    clientSecret: 'client-secret-1',
    secret: SECRET,
    allow: { domains: ['acme.com'] },
    fetch: idp.fetch,
    now,
    ...overrides,
  })
  const schema = defineSchema({
    types: [defineType({ name: 'post', fields: { title: f.string().required() } })],
    plugins: [oidcSchema(provider ? { provider } : {})],
  })
  const host: Host = createHost(
    { schema, store: memoryStore({ capabilities: { drafts } }), plugins: [plugin] },
    { mode: 'hosted' },
  )
  const handler = createHandler(host, { basePath })
  const route = provider ?? 'oidc'

  /** A browser with a cookie jar. It follows nothing by itself. */
  const jar = new Map<string, string>()
  async function browse(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const response = await handler(new Request(url, { ...init, headers }))
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';').map((part) => part.trim())
      const at = pair!.indexOf('=')
      const name = pair!.slice(0, at)
      if (attributes.includes('Max-Age=0')) jar.delete(name)
      else jar.set(name, pair!.slice(at + 1))
    }
    return response
  }

  async function begin(returnTo?: string) {
    const start = await browse(
      `${ORIGIN}${basePath}/auth/${route}/start${returnTo === undefined ? '' : `?return=${encodeURIComponent(returnTo)}`}`,
    )
    expect(start.status).toBe(303)
    return start.headers.get('location')!
  }

  async function signIn(sub: string, returnTo?: string, opts: { error?: string } = {}) {
    const back = await idp.approve(await begin(returnTo), sub, opts)
    return browse(back)
  }

  const call = (name: string, input: unknown) =>
    browse(`${ORIGIN}${basePath}/v1/op/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(input),
    })

  const whoami = async () => (await (await call('system.info', {})).json()).actor

  return {
    idp,
    host,
    jar,
    browse,
    begin,
    signIn,
    call,
    whoami,
    route,
    advance: (ms: number) => (clock += ms),
  }
}

/** The account document id: the provider, then the first 16 bytes of SHA-256 of the sub, in hex. */
async function accountIdOf(sub: string, provider = 'oidc') {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub)))
  return `${provider}-${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

const errorOf = (response: Response) =>
  new URL(response.headers.get('location')!, ORIGIN).searchParams.get('vandra-login-error')

describe('signing in with OpenID Connect', () => {
  it('runs the code flow with state, nonce and PKCE, sets a session and returns to the Studio', async () => {
    const { jar, begin, signIn, call, host, whoami } = await setup()
    const authorize = new URL(await begin())
    expect(authorize.origin + authorize.pathname).toBe(`${ISSUER}/authorize`)
    expect(authorize.searchParams.get('response_type')).toBe('code')
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/oidc/callback`)
    expect(authorize.searchParams.get('scope')).toBe('openid profile email')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(authorize.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect([...jar.keys()]).toEqual(['__Host-vandra_oidc_oidc'])

    jar.clear()
    const done = await signIn('ada-1')
    expect(done.status).toBe(303)
    expect(done.headers.get('location')).toBe('/studio')
    expect([...jar.keys()]).toEqual(['__Host-vandra_session'])

    expect(await whoami()).toMatchObject({
      id: 'oidc:ada-1',
      kind: 'person',
      name: 'Ada Lovelace',
      anonymous: false,
    })
    const info = await (await call('system.info', {})).json()
    expect(info.logins).toEqual([
      { plugin: 'auth-oidc', label: 'Sign in', start: '/auth/oidc/start', logout: '/auth/oidc/logout' },
    ])

    const made = await call('documents.create', { type: 'post', document: { title: 'Hello' } })
    expect(made.status).toBe(200)
    expect((await made.json()).document._updatedBy).toBe('oidc:ada-1')
    expect(await host.resolveActors(['oidc:ada-1'])).toEqual([
      { id: 'oidc:ada-1', name: 'Ada Lovelace', avatarUrl: 'https://pics.test/ada' },
    ])
  })

  it('puts the verified email and roles on the actor', async () => {
    const { signIn, host, jar } = await setup({ roles: { claim: 'groups', map: { editors: ['editor'] } } })
    await signIn('ada-1')
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const actor = await host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie } }))
    expect(actor.claims.oidc).toEqual({
      provider: 'oidc',
      issuer: ISSUER,
      sub: 'ada-1',
      email: 'ada@acme.com',
    })
    expect(actorRoles(actor)).toEqual(['editor'])
  })

  it('copies role names as they are without a map, or takes them from a function', async () => {
    const copied = await setup({ roles: { claim: 'groups' } })
    await copied.signIn('ada-1')
    const cookie = [...copied.jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const actor = await copied.host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie } }))
    expect(actorRoles(actor)).toEqual(['editors', 'staff'])

    const fn = await setup({ roles: (claims) => (claims.sub === 'ada-1' ? ['admin', 'bad role!'] : []) })
    await fn.signIn('ada-1')
    const fnCookie = [...fn.jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const fnActor = await fn.host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie: fnCookie } }))
    expect(actorRoles(fnActor)).toEqual(['admin'])
  })

  // One case per test: each builds its own fake provider, which is slow on CI.
  // Grace's email is not verified, so neither domains nor emails let her in.
  // "true" as a string counts for email_verified, as some providers send it.
  it.each<[string, OidcAuthOptions['allow'], string, string | null]>([
    ['a verified email in an allowed domain', { domains: ['acme.com'] }, 'ada-1', null],
    ['an unverified email in an allowed domain', { domains: ['acme.com'] }, 'grace-2', 'not_allowed'],
    ['an unverified allowed email', { emails: ['grace@acme.com'] }, 'grace-2', 'not_allowed'],
    ['an allowed email in another case', { emails: ['ADA@acme.com'] }, 'ada-1', null],
    ['email_verified sent as a string', { domains: ['acme.com'] }, 'auth0|weird/sub id', null],
    ['an allowed domain', { domains: ['evil.example'] }, 'mallory-3', null],
    ['an allowed group', { groups: ['staff'] }, 'grace-2', null],
    ['a group not allowed', { groups: ['editors'] }, 'grace-2', 'not_allowed'],
    ['an allowed subject', { subjects: ['mallory-3'] }, 'mallory-3', null],
    ['a custom check that passes', { check: (c) => c.sub === 'grace-2' }, 'grace-2', null],
    ['a custom check that fails', { check: (c) => c.sub === 'grace-2' }, 'ada-1', 'not_allowed'],
  ])('checks allow rules: %s', async (_name, allow, sub, error) => {
    expect(errorOf(await (await setup({ allow })).signIn(sub))).toBe(error)
  })

  it('refuses people the allow rules do not name, and keeps no session', async () => {
    const { signIn, jar } = await setup()
    const done = await signIn('mallory-3', '/studio')
    expect(done.headers.get('location')).toBe('/studio?vandra-login-error=not_allowed')
    expect(jar.size).toBe(0)
  })

  it('reports a sign-in the person cancelled, and other provider errors as failed', async () => {
    const { signIn } = await setup()
    expect((await signIn('ada-1', '/studio#top', { error: 'access_denied' })).headers.get('location')).toBe(
      '/studio?vandra-login-error=denied#top',
    )
    expect(errorOf(await signIn('ada-1', '/studio', { error: 'login_required' }))).toBe('failed')
  })

  it('honours return on the same origin only', async () => {
    const { signIn } = await setup()
    expect((await signIn('ada-1', `${ORIGIN}/studio/post/abc?x=1`)).headers.get('location')).toBe(
      `${ORIGIN}/studio/post/abc?x=1`,
    )
    for (const bad of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)'])
      expect((await signIn('ada-1', bad)).headers.get('location')).toBe('/studio')
  })

  it('works under a base path, with a named provider and a configured redirect', async () => {
    const { begin, signIn, whoami } = await setup(
      { provider: 'okta', redirect: '/admin', label: 'Sign in with Okta' },
      { basePath: '/cms' },
    )
    expect(new URL(await begin()).searchParams.get('redirect_uri')).toBe(`${ORIGIN}/cms/auth/okta/callback`)
    expect((await signIn('ada-1')).headers.get('location')).toBe('/admin')
    expect((await whoami()).id).toBe('okta:ada-1')
  })

  it('reads claims from userinfo, keeping the ID token claims, and refuses one for someone else', async () => {
    const withInfo = await setup({}, { provider: { userinfo: true } })
    expect(errorOf(await withInfo.signIn('ada-1'))).toBeNull()
    expect((await withInfo.whoami()).name).toBe('Ada Lovelace')

    const other = await setup({}, { provider: { userinfo: true } })
    other.idp.setTamper({ userinfo: (claims) => ({ ...claims, sub: 'mallory-3' }) })
    expect(errorOf(await other.signIn('ada-1'))).toBe('failed')

    const off = await setup({ userinfo: false }, { provider: { userinfo: true } })
    // Without userinfo the ID token has no email, so the domain rule cannot pass.
    expect(errorOf(await off.signIn('ada-1'))).toBe('not_allowed')
  })

  it('authenticates with client_secret_post, or as a public client with PKCE', async () => {
    const post = await setup({}, { provider: { authMethod: 'client_secret_post' } })
    expect(errorOf(await post.signIn('ada-1'))).toBeNull()
    const pub = await setup({ clientSecret: undefined }, { provider: { clientSecret: undefined } })
    expect(errorOf(await pub.signIn('ada-1'))).toBeNull()
    const wrong = await setup({ clientSecret: 'wrong' })
    expect(errorOf(await wrong.signIn('ada-1'))).toBe('failed')
  })

  it('accepts ES256 tokens', async () => {
    const es = await setup({}, { provider: { alg: 'ES256' } })
    expect(errorOf(await es.signIn('ada-1'))).toBeNull()
  })

  it('revokes the access token when the provider offers revocation', async () => {
    const { signIn, idp } = await setup({}, { provider: { revocation: true } })
    await signIn('ada-1')
    expect(idp.accessTokens.size).toBe(0)
  })

  it('follows a key rotation, fetching the keys again', async () => {
    const { signIn, idp, advance } = await setup()
    expect(errorOf(await signIn('ada-1'))).toBeNull()
    await idp.rotate()
    advance(31_000)
    expect(errorOf(await signIn('ada-1'))).toBeNull()
  })

  it('skips PKCE when turned off', async () => {
    const { begin, signIn } = await setup({ pkce: false })
    expect(new URL(await begin()).searchParams.has('code_challenge')).toBe(false)
    expect(errorOf(await signIn('ada-1'))).toBeNull()
  })

  it('passes extra authorization parameters but not ones the flow owns', async () => {
    const { begin } = await setup({ authorizationParams: { prompt: 'select_account', hd: 'acme.com' } })
    const url = new URL(await begin())
    expect(url.searchParams.get('prompt')).toBe('select_account')
    expect(url.searchParams.get('hd')).toBe('acme.com')
    await expect(setup({ authorizationParams: { state: 'x' } })).rejects.toThrow(/state/)
  })
})

describe('the ID token', () => {
  const cases: [string, Parameters<Awaited<ReturnType<typeof fakeOidc>>['setTamper']>[0]][] = [
    ['another issuer', { claims: (c) => ({ ...c, iss: 'https://evil.example' }) }],
    ['another audience', { claims: (c) => ({ ...c, aud: 'client-2' }) }],
    ['several audiences without azp', { claims: (c) => ({ ...c, aud: ['client-1', 'client-2'] }) }],
    ['an azp for another client', { claims: (c) => ({ ...c, azp: 'client-2' }) }],
    ['an expiry in the past', { claims: (c) => ({ ...c, exp: (c.iat as number) - 120 }) }],
    ['no expiry', { claims: ({ exp: _, ...c }) => c }],
    ['an issue time in the future', { claims: (c) => ({ ...c, iat: (c.iat as number) + 3600 }) }],
    ['a wrong nonce', { claims: (c) => ({ ...c, nonce: 'other' }) }],
    ['no nonce', { claims: ({ nonce: _, ...c }) => c }],
    ['no sub', { claims: ({ sub: _, ...c }) => c }],
    ['a signature by another key', { foreignKey: true }],
    [
      'alg none',
      { header: (h) => ({ ...h, alg: 'none' }), token: (t) => `${t.split('.').slice(0, 2).join('.')}.` },
    ],
    ['alg HS256', { header: (h) => ({ ...h, alg: 'HS256' }) }],
    ['an unknown kid', { header: (h) => ({ ...h, kid: 'nope' }) }],
    ['a crit header', { header: (h) => ({ ...h, crit: ['exp'] }) }],
    [
      'a changed payload',
      {
        token: (t) => {
          const [h, , s] = t.split('.')
          return `${h}.${btoa('{"sub":"ada-1"}').replace(/=+$/, '')}.${s}`
        },
      },
    ],
    ['garbage', { token: () => 'not.a.jwt' }],
  ]
  for (const [name, tamper] of cases)
    it(`is refused with ${name}`, async () => {
      const { signIn, idp, jar } = await setup({ allow: { check: () => true } })
      idp.setTamper(tamper)
      expect(errorOf(await signIn('ada-1'))).toBe('failed')
      expect(jar.has('__Host-vandra_session')).toBe(false)
    })

  it('is accepted with an azp and several audiences, and within the clock tolerance', async () => {
    const { signIn, idp } = await setup()
    idp.setTamper({
      claims: (c) => ({ ...c, aud: ['client-1', 'api'], azp: 'client-1', exp: (c.iat as number) - 30 }),
    })
    expect(errorOf(await signIn('ada-1'))).toBeNull()
  })
})

describe('the provider', () => {
  it('must name the configured issuer in its discovery document', async () => {
    const { begin, browse, route } = await setup(
      {},
      { provider: { discoveryIssuer: 'https://evil.example' } },
    )
    const start = await browse(`${ORIGIN}/auth/${route}/start?return=/studio`)
    expect(start.headers.get('location')).toBe('/studio?vandra-login-error=failed')
    void begin
  })

  it('must send iss on the callback when it says it will, and the right one (RFC 9207)', async () => {
    const { begin, browse, idp } = await setup({}, { provider: { issParameter: true } })
    const back = new URL(await idp.approve(await begin(), 'ada-1'))
    back.searchParams.delete('iss')
    expect(errorOf(await browse(back.href))).toBe('failed')
    const forged = new URL(await idp.approve(await begin(), 'ada-1'))
    forged.searchParams.set('iss', 'https://evil.example')
    expect(errorOf(await browse(forged.href))).toBe('failed')
    expect(errorOf(await browse(await idp.approve(await begin(), 'ada-1')))).toBeNull()
  })

  it('fails closed when it cannot be reached', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const { browse } = await setup({ fetch: failing })
    const start = await browse(`${ORIGIN}/auth/oidc/start`)
    expect(errorOf(start)).toBe('failed')
  })
})

describe('the flow state', () => {
  it('refuses a callback without its state cookie, with a wrong state, or replayed', async () => {
    const { browse, idp, jar, begin, signIn } = await setup()
    const back = await idp.approve(await begin('/studio'), 'ada-1')
    const saved = new Map(jar)
    jar.clear()
    expect((await browse(back)).headers.get('location')).toBe('/studio?vandra-login-error=expired')
    for (const [k, v] of saved) jar.set(k, v)
    const forged = new URL(back)
    forged.searchParams.set('state', 'x'.repeat(43))
    expect(errorOf(await browse(forged.href))).toBe('expired')
    expect(jar.has('__Host-vandra_oidc_oidc')).toBe(false)
    expect(errorOf(await browse(back))).toBe('expired')
    expect(jar.has('__Host-vandra_session')).toBe(false)
    expect(errorOf(await signIn('ada-1'))).toBeNull()
  })

  it('refuses a code used twice', async () => {
    const { browse, idp, jar, begin } = await setup()
    const back = await idp.approve(await begin(), 'ada-1')
    const saved = new Map(jar)
    expect(errorOf(await browse(back))).toBeNull()
    jar.clear()
    for (const [k, v] of saved) jar.set(k, v)
    expect(errorOf(await browse(back))).toBe('failed')
  })

  it('refuses a state cookie that is more than ten minutes old', async () => {
    const { browse, idp, begin, advance } = await setup()
    const back = await idp.approve(await begin(), 'ada-1')
    advance(601_000)
    expect(errorOf(await browse(back))).toBe('expired')
  })

  it('does not accept the state cookie as a session', async () => {
    const { begin, host, jar } = await setup()
    await begin()
    const value = jar.get('__Host-vandra_oidc_oidc')!
    const actor = await host.authenticate(
      new Request(`${ORIGIN}/`, { headers: { cookie: `__Host-vandra_session=${value}` } }),
    )
    expect(actor.id).toBe('anonymous')
  })
})

describe('sessions', () => {
  it('ends when it expires, and the request is then anonymous', async () => {
    const { signIn, whoami, call, advance } = await setup({ sessionMaxAge: 3600 })
    await signIn('ada-1')
    expect((await whoami()).id).toBe('oidc:ada-1')
    advance(3_601_000)
    expect((await whoami()).anonymous).toBe(true)
    expect((await call('documents.create', { type: 'post', document: { title: 'x' } })).status).toBe(401)
  })

  it('ends for one person when they are signed out, and for nobody else', async () => {
    const { signIn, call, whoami, jar, host, advance } = await setup()
    await signIn('ada-1')
    const ada = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const asAda = () => host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie: ada } }))
    expect((await asAda()).id).toBe('oidc:ada-1')

    jar.clear()
    await signIn('auth0|weird/sub id')
    expect((await call('authOidc.signOut', { id: 'oidc:nobody' })).status).toBe(404)
    const done = await call('authOidc.signOut', { id: 'oidc:ada-1' })
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ id: 'oidc:ada-1', signedOutAt: expect.any(String) })

    // Ada's cookie is still signed and in date, and is no longer a session. The other person's is untouched.
    expect((await asAda()).id).toBe('anonymous')
    expect((await whoami()).id).toBe('oidc:auth0|weird/sub id')

    // Signing in again starts a session after the sign-out, which counts.
    advance(3 * 24 * 60 * 60 * 1000 + Math.abs(Date.now() - Date.parse('2026-12-15T12:00:00.000Z')))
    jar.clear()
    await signIn('ada-1')
    expect((await whoami()).id).toBe('oidc:ada-1')
  })

  it('is not accepted once the rules, the issuer or the client change', async () => {
    const before = await setup()
    await before.signIn('ada-1')
    const cookie = [...before.jar].map(([k, v]) => `${k}=${v}`).join('; ')
    for (const changed of [
      { allow: { domains: ['acme.com', 'other.com'] } },
      { clientId: 'client-2' },
      { issuer: 'https://idp2.example.com' },
      { roles: { claim: 'groups' } },
    ] as Partial<OidcAuthOptions>[]) {
      const after = await setup(changed)
      const actor = await after.host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie } }))
      expect(actor.id).toBe('anonymous')
    }
  })

  it('is not read by another provider sharing the cookie', async () => {
    const google = await setup({ provider: 'google' })
    await google.signIn('ada-1')
    const cookie = [...google.jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const okta = await setup({ provider: 'okta' })
    expect((await okta.host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie } }))).id).toBe(
      'anonymous',
    )
  })

  it('needs an Origin for cookie requests that write, through the server rules', async () => {
    const { signIn, browse } = await setup()
    await signIn('ada-1')
    const response = await browse(`${ORIGIN}/v1/op/documents.create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'post', document: { title: 'x' } }),
    })
    expect(response.status).toBe(403)
  })

  it('signs out with a POST from the same origin', async () => {
    const { signIn, browse, jar, whoami } = await setup()
    await signIn('ada-1')
    expect((await browse(`${ORIGIN}/auth/oidc/logout`)).status).toBe(405)
    expect(
      (
        await browse(`${ORIGIN}/auth/oidc/logout`, {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403)
    expect(jar.has('__Host-vandra_session')).toBe(true)
    const out = await browse(`${ORIGIN}/auth/oidc/logout`, { method: 'POST', headers: { origin: ORIGIN } })
    expect(out.status).toBe(204)
    expect(jar.has('__Host-vandra_session')).toBe(false)
    expect((await whoami()).anonymous).toBe(true)
  })
})

describe('accounts', () => {
  it('stores the public profile once, updates it when it changes, and hides it from everyone', async () => {
    const { signIn, host, idp, call } = await setup()
    await signIn('ada-1')
    const id = await accountIdOf('ada-1')
    const [first] = await host.core.store.get([id], { perspective: 'published' })
    expect(first).toMatchObject({ sub: 'ada-1', name: 'Ada Lovelace', email: 'ada@acme.com' })
    await signIn('ada-1')
    const [same] = await host.core.store.get([id], { perspective: 'published' })
    expect(same!._rev).toBe(first!._rev)
    idp.people.get('ada-1')!.name = 'Ada King'
    await signIn('ada-1')
    expect(await host.resolveActors(['oidc:ada-1'])).toMatchObject([{ name: 'Ada King' }])

    expect((await (await call('documents.get', { id })).json()).document ?? null).toBeNull()
    const patched = await call('documents.patch', { id, patch: [{ set: { path: ['name'], value: 'x' } }] })
    expect(patched.status).toBeGreaterThanOrEqual(400)
  })

  it('handles subjects with any characters', async () => {
    const { signIn, host, whoami } = await setup()
    expect(errorOf(await signIn('auth0|weird/sub id'))).toBeNull()
    expect((await whoami()).id).toBe('oidc:auth0|weird/sub id')
    expect(await host.resolveActors(['oidc:auth0|weird/sub id'])).toMatchObject([{ name: 'Odd' }])
  })

  it('works on a store without drafts', async () => {
    const { signIn, host } = await setup({}, { drafts: false })
    await signIn('ada-1')
    expect(await host.resolveActors(['oidc:ada-1'])).toMatchObject([{ name: 'Ada Lovelace' }])
  })
})

describe('options', () => {
  const base = { issuer: ISSUER, clientId: 'c', clientSecret: 's', secret: SECRET }
  it('requires allow rules', () => {
    expect(() => oidcAuth({ ...base } as OidcAuthOptions)).toThrow(/allow/)
    expect(() => oidcAuth({ ...base, allow: {} })).toThrow(/at least one rule/)
    expect(() => oidcAuth({ ...base, allow: { domains: ['not a domain'] } })).toThrow(/domains/)
  })
  it('requires a long secret and an https issuer', () => {
    expect(() => oidcAuth({ ...base, secret: 'short', allow: { subjects: ['a'] } })).toThrow(/32/)
    expect(() => oidcAuth({ ...base, issuer: 'http://idp.example', allow: { subjects: ['a'] } })).toThrow(
      /https/,
    )
    expect(() =>
      oidcAuth({ ...base, issuer: 'http://localhost:8080/realms/x', allow: { subjects: ['a'] } }),
    ).not.toThrow()
  })
  it('refuses provider ids core keeps or that do not fit', () => {
    for (const provider of ['system', 'local', 'preview', 'Okta', 'my-idp', ''])
      expect(() => oidcAuth({ ...base, provider, allow: { subjects: ['a'] } })).toThrow(/provider/)
  })
  it('refuses unsupported algorithms', () => {
    expect(() => oidcAuth({ ...base, allow: { subjects: ['a'] }, algorithms: ['HS256' as 'RS256'] })).toThrow(
      /supported/,
    )
  })
  it('asks for the schema half, with the provider', () => {
    expect(() =>
      createHost(
        {
          schema: defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string() } })] }),
          store: memoryStore(),
          plugins: [oidcAuth({ ...base, provider: 'okta', allow: { subjects: ['a'] } })],
        },
        { mode: 'hosted' },
      ),
    ).toThrow(/oidcSchema\(\{ provider: 'okta' \}\)/)
  })
})

describe('safeReturn', () => {
  it('keeps paths and same-origin URLs only', () => {
    expect(safeReturn('/a?b#c', ORIGIN)).toBe('/a?b#c')
    expect(safeReturn(`${ORIGIN}/x`, ORIGIN)).toBe(`${ORIGIN}/x`)
    for (const bad of ['//x.example', '/\\x.example', '/\tx', 'https://x.example', 'data:text/html,x', ''])
      expect(safeReturn(bad, ORIGIN)).toBeUndefined()
  })
})

describe('responses from the provider', () => {
  it('are not read past 1 MB', async () => {
    const { idp, signIn } = await setup({ allow: { check: () => true } })
    const real = idp.fetch
    const huge = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (!url.pathname.endsWith('/token')) return real(input, init)
      const chunk = new TextEncoder().encode(' '.repeat(64 * 1024))
      let sent = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ > 40) controller.close()
          else controller.enqueue(chunk)
        },
      })
      return new Response(body, { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const plugin = await setup({ allow: { check: () => true }, fetch: huge })
    expect(errorOf(await plugin.signIn('ada-1'))).toBe('failed')
    void signIn
  })
})

describe('oidcSchema', () => {
  it('keeps the account type name a literal, so a typed client keeps the project types', () => {
    expectTypeOf(oidcSchema().types[0].name).toEqualTypeOf<'authOidc.account'>()
    expectTypeOf(oidcSchema({ provider: 'okta' }).types[0].name).toEqualTypeOf<'authOidcOkta.account'>()
    expect(oidcSchema({ provider: 'okta' }).types[0].name).toBe('authOidcOkta.account')
    const schema = defineSchema({
      types: [defineType({ name: 'post', fields: { title: f.string() } })],
      plugins: [oidcSchema()],
    })
    expectTypeOf<keyof typeof schema.types>().toEqualTypeOf<'post' | 'authOidc.account' | 'vandra.asset'>()
  })
})
