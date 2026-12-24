import { createHost, defineSchema, defineType, f, type Host } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { type GithubAuthOptions, githubAuth, safeReturn } from '../src/index.js'
import { githubSchema } from '../src/schema.js'
import { fakeGithub } from './fake-github.js'

const ORIGIN = 'https://cms.example.com'
const SECRET = 'a-test-secret-that-is-long-enough-1234'
const schema = defineSchema({
  types: [defineType({ name: 'post', fields: { title: f.string().required() } })],
  plugins: [githubSchema()],
})

function setup(
  overrides: Partial<GithubAuthOptions> = {},
  { basePath = '', drafts = true }: { basePath?: string; drafts?: boolean } = {},
) {
  const gh = fakeGithub({ clientId: 'client-1', clientSecret: 'client-secret-1' })
  gh.add({
    id: 101,
    login: 'Ada',
    name: 'Ada Lovelace',
    avatarUrl: 'https://avatars.test/101',
    orgs: ['acme'],
  })
  gh.add({ id: 102, login: 'grace', teams: ['acme/editors'] })
  gh.add({ id: 103, login: 'linus', repos: { 'acme/site': 'push', 'acme/docs': 'pull' } })
  gh.add({ id: 104, login: 'mallory' })
  let clock = Date.parse('2026-12-14T12:00:00.000Z')
  const plugin = githubAuth({
    clientId: 'client-1',
    clientSecret: 'client-secret-1',
    secret: SECRET,
    allow: { users: ['ada'] },
    github: { url: 'https://github.test', apiUrl: 'https://api.github.test' },
    fetch: gh.fetch,
    now: () => clock,
    ...overrides,
  })
  const host: Host = createHost(
    { schema, store: memoryStore({ capabilities: { drafts } }), plugins: [plugin] },
    { mode: 'hosted' },
  )
  const handler = createHandler(host, { basePath })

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
      const maxAge = attributes.find((a) => a.startsWith('Max-Age='))
      if (maxAge === 'Max-Age=0') jar.delete(name)
      else jar.set(name, pair!.slice(at + 1))
    }
    return response
  }

  async function signIn(userId: number, returnTo?: string, opts: { deny?: boolean } = {}) {
    const start = await browse(
      `${ORIGIN}${basePath}/auth/github/start${returnTo === undefined ? '' : `?return=${encodeURIComponent(returnTo)}`}`,
    )
    expect(start.status).toBe(303)
    const back = await gh.approve(start.headers.get('location')!, userId, opts)
    return browse(back)
  }

  const call = (name: string, input: unknown) =>
    browse(`${ORIGIN}${basePath}/v1/op/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(input),
    })

  return { gh, host, handler, jar, browse, signIn, call, advance: (ms: number) => (clock += ms) }
}

describe('signing in with GitHub', () => {
  it('runs the web flow with state and PKCE, sets a session and returns to the Studio', async () => {
    const { gh, jar, browse, signIn, call, host } = setup()
    const start = await browse(`${ORIGIN}/auth/github/start`)
    const authorize = new URL(start.headers.get('location')!)
    expect(authorize.origin + authorize.pathname).toBe('https://github.test/login/oauth/authorize')
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/github/callback`)
    expect(authorize.searchParams.get('scope')).toBe('read:user')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect([...jar.keys()]).toEqual(['__Host-vandra_oauth_github'])
    const stateCookie = start.headers.getSetCookie()[0]!
    expect(stateCookie).toMatch(/Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax/)

    jar.clear()
    const done = await signIn(101)
    expect(done.status).toBe(303)
    expect(done.headers.get('location')).toBe('/studio')
    expect([...jar.keys()]).toEqual(['__Host-vandra_session'])
    // GitHub's token was revoked once it had been used.
    expect(gh.tokens.size).toBe(0)

    const info = await (await call('system.info', {})).json()
    expect(info.actor).toMatchObject({
      id: 'github:101',
      kind: 'person',
      name: 'Ada Lovelace',
      anonymous: false,
    })
    expect(info.logins).toEqual([
      {
        plugin: 'auth-github',
        label: 'Sign in with GitHub',
        start: '/auth/github/start',
        logout: '/auth/github/logout',
      },
    ])

    const made = await call('documents.create', { type: 'post', document: { title: 'Hello' } })
    expect(made.status).toBe(200)
    expect((await made.json()).document._updatedBy).toBe('github:101')
    expect(await host.resolveActors(['github:101'])).toEqual([
      { id: 'github:101', name: 'Ada Lovelace', avatarUrl: 'https://avatars.test/101' },
    ])
  })

  it('honours return on the same origin only', async () => {
    const { signIn } = setup()
    expect((await signIn(101, `${ORIGIN}/studio/post/abc?x=1`)).headers.get('location')).toBe(
      `${ORIGIN}/studio/post/abc?x=1`,
    )
    expect((await signIn(101, '/somewhere')).headers.get('location')).toBe('/somewhere')
    for (const bad of [
      'https://evil.example/',
      '//evil.example/',
      '/\\evil.example',
      'javascript:alert(1)',
      `${ORIGIN.replace('https', 'http')}/x`,
    ])
      expect((await signIn(101, bad)).headers.get('location')).toBe('/studio')
  })

  it('works under a base path and with a configured redirect', async () => {
    const { signIn, browse } = setup({ redirect: '/admin' }, { basePath: '/cms' })
    const start = await browse(`${ORIGIN}/cms/auth/github/start`)
    expect(new URL(start.headers.get('location')!).searchParams.get('redirect_uri')).toBe(
      `${ORIGIN}/cms/auth/github/callback`,
    )
    expect((await signIn(101)).headers.get('location')).toBe('/admin')
  })

  it('defaults to the Studio under the base path', async () => {
    const { signIn } = setup({}, { basePath: '/cms' })
    expect((await signIn(101)).headers.get('location')).toBe('/cms/studio')
  })

  it('refuses people the allow rules do not name, and says why', async () => {
    const { signIn, jar, gh } = setup()
    const done = await signIn(104, '/studio')
    expect(done.headers.get('location')).toBe('/studio?vandra-login-error=not_allowed')
    expect(jar.size).toBe(0)
    expect(gh.tokens.size).toBe(0)
  })

  it('reports a sign-in the person cancelled', async () => {
    const { signIn } = setup()
    expect((await signIn(101, '/studio#top', { deny: true })).headers.get('location')).toBe(
      '/studio?vandra-login-error=denied#top',
    )
  })

  it('checks organisations, teams and repositories, asking for read:org only when needed', async () => {
    const orgs = setup({ allow: { orgs: ['acme'] } })
    const start = await orgs.browse(`${ORIGIN}/auth/github/start`)
    expect(new URL(start.headers.get('location')!).searchParams.get('scope')).toBe('read:user read:org')
    expect((await orgs.signIn(101)).headers.get('location')).toBe('/studio')
    expect((await setup({ allow: { orgs: ['acme'] } }).signIn(102)).headers.get('location')).toContain(
      'not_allowed',
    )

    expect((await setup({ allow: { teams: ['acme/editors'] } }).signIn(102)).headers.get('location')).toBe(
      '/studio',
    )
    expect(
      (await setup({ allow: { teams: ['acme/editors'] } }).signIn(101)).headers.get('location'),
    ).toContain('not_allowed')

    expect((await setup({ allow: { repository: 'acme/site' } }).signIn(103)).headers.get('location')).toBe(
      '/studio',
    )
    expect(
      (await setup({ allow: { repository: 'acme/docs' } }).signIn(103)).headers.get('location'),
    ).toContain('not_allowed')
  })

  it('refuses a callback without its state cookie, with a wrong state, or replayed', async () => {
    const { browse, gh, jar, signIn } = setup()
    const start = await browse(`${ORIGIN}/auth/github/start?return=/studio`)
    const back = await gh.approve(start.headers.get('location')!, 101)
    // A callback opened in another browser, or forged by another site, has no state cookie.
    const saved = new Map(jar)
    jar.clear()
    expect((await browse(back)).headers.get('location')).toBe('/studio?vandra-login-error=expired')
    // The right cookie with someone else's state.
    for (const [k, v] of saved) jar.set(k, v)
    const forged = new URL(back)
    forged.searchParams.set('state', 'x'.repeat(43))
    expect((await browse(forged.href)).headers.get('location')).toContain('vandra-login-error=expired')
    // The state cookie is single use: it was cleared by that attempt.
    expect(jar.has('__Host-vandra_oauth_github')).toBe(false)
    expect((await browse(back)).headers.get('location')).toContain('vandra-login-error=expired')
    expect(jar.has('__Host-vandra_session')).toBe(false)
    // And a normal sign-in still works.
    expect((await signIn(101)).headers.get('location')).toBe('/studio')
  })

  it('refuses a state cookie that is more than ten minutes old', async () => {
    const { browse, gh, advance } = setup()
    const start = await browse(`${ORIGIN}/auth/github/start`)
    const back = await gh.approve(start.headers.get('location')!, 101)
    advance(601_000)
    expect((await browse(back)).headers.get('location')).toContain('vandra-login-error=expired')
  })

  it('fails closed when the code exchange fails', async () => {
    const { browse, gh } = setup({ clientSecret: 'wrong' })
    const start = await browse(`${ORIGIN}/auth/github/start`)
    const back = await gh.approve(start.headers.get('location')!, 101)
    expect((await browse(back)).headers.get('location')).toContain('vandra-login-error=failed')
  })

  it('fails closed when GitHub cannot be reached', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const { browse, gh } = setup({ fetch: failing })
    const start = await browse(`${ORIGIN}/auth/github/start`)
    const back = await gh.approve(start.headers.get('location')!, 101)
    expect((await browse(back)).headers.get('location')).toContain('vandra-login-error=failed')
  })

  it('skips PKCE when turned off', async () => {
    const { browse, signIn } = setup({ pkce: false })
    const start = await browse(`${ORIGIN}/auth/github/start`)
    expect(new URL(start.headers.get('location')!).searchParams.has('code_challenge')).toBe(false)
    expect((await signIn(101)).headers.get('location')).toBe('/studio')
  })
})

describe('sessions', () => {
  it('ends when it expires, and the request is then anonymous', async () => {
    const { signIn, call, advance } = setup({ sessionMaxAge: 3600 })
    await signIn(101)
    expect((await (await call('system.info', {})).json()).actor.id).toBe('github:101')
    advance(3_601_000)
    expect((await (await call('system.info', {})).json()).actor.anonymous).toBe(true)
    expect((await call('documents.create', { type: 'post', document: { title: 'x' } })).status).toBe(401)
  })

  it('ends for one person when they are signed out, and for nobody else', async () => {
    const { signIn, call, jar, host, advance } = setup({ allow: { users: ['ada', 'grace'] } })
    await signIn(101)
    const ada = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const asAda = () => host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie: ada } }))
    expect((await asAda()).id).toBe('github:101')

    jar.clear()
    await signIn(102)
    expect((await call('authGithub.signOut', { id: 'github:999' })).status).toBe(404)
    const done = await call('authGithub.signOut', { id: 'github:101' })
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ id: 'github:101', signedOutAt: expect.any(String) })

    // Ada's cookie is still signed and in date, and is no longer a session. Grace's is untouched.
    expect((await asAda()).id).toBe('anonymous')
    expect((await (await call('system.info', {})).json()).actor.id).toBe('github:102')

    // Signing in again starts a session after the sign-out, which counts.
    advance(3 * 24 * 60 * 60 * 1000 + Math.abs(Date.now() - Date.parse('2026-12-14T12:00:00.000Z')))
    jar.clear()
    await signIn(101)
    expect((await (await call('system.info', {})).json()).actor.id).toBe('github:101')
  })

  it('is not accepted once the allow rules change', async () => {
    const before = setup()
    await before.signIn(101)
    const cookie = [...before.jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const after = setup({ allow: { users: ['ada', 'grace'] } })
    const actor = await after.host.authenticate(new Request(`${ORIGIN}/`, { headers: { cookie } }))
    expect(actor.id).toBe('anonymous')
  })

  it('needs an Origin for cookie requests that write, through the server rules', async () => {
    const { signIn, browse } = setup()
    await signIn(101)
    const response = await browse(`${ORIGIN}/v1/op/documents.create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'post', document: { title: 'x' } }),
    })
    expect(response.status).toBe(403)
    const crossSite = await browse(`${ORIGIN}/v1/op/documents.create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ type: 'post', document: { title: 'x' } }),
    })
    expect(crossSite.status).toBe(403)
  })

  it('signs out with a POST from the same origin', async () => {
    const { signIn, browse, jar, call } = setup()
    await signIn(101)
    expect((await browse(`${ORIGIN}/auth/github/logout`)).status).toBe(405)
    expect(
      (
        await browse(`${ORIGIN}/auth/github/logout`, {
          method: 'POST',
          headers: { origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403)
    expect(jar.has('__Host-vandra_session')).toBe(true)
    const out = await browse(`${ORIGIN}/auth/github/logout`, { method: 'POST', headers: { origin: ORIGIN } })
    expect(out.status).toBe(204)
    expect(jar.has('__Host-vandra_session')).toBe(false)
    expect((await (await call('system.info', {})).json()).actor.anonymous).toBe(true)
  })

  it('does not accept the state cookie as a session', async () => {
    const { browse, host, jar } = setup()
    await browse(`${ORIGIN}/auth/github/start`)
    const value = jar.get('__Host-vandra_oauth_github')!
    const actor = await host.authenticate(
      new Request(`${ORIGIN}/`, { headers: { cookie: `__Host-vandra_session=${value}` } }),
    )
    expect(actor.id).toBe('anonymous')
  })
})

describe('accounts', () => {
  it('stores the public profile once, updates it when it changes, and hides it from everyone', async () => {
    const { signIn, host, gh, call } = setup()
    await signIn(101)
    const [first] = await host.core.store.get(['github-101'], { perspective: 'published' })
    expect(first).toMatchObject({ githubId: 101, login: 'Ada', name: 'Ada Lovelace' })
    await signIn(101)
    const [same] = await host.core.store.get(['github-101'], { perspective: 'published' })
    expect(same!._rev).toBe(first!._rev)
    gh.users.get(101)!.name = 'Ada King'
    await signIn(101)
    expect(await host.resolveActors(['github:101'])).toMatchObject([{ name: 'Ada King' }])

    expect((await (await call('documents.get', { id: 'github-101' })).json()).document ?? null).toBeNull()
    const schemaTypes = (await (await call('schema.get', {})).json()).types.map(
      (t: { name: string }) => t.name,
    )
    expect(schemaTypes).not.toContain('authGithub.account')
    const patched = await call('documents.patch', {
      id: 'github-101',
      patch: [{ set: { path: ['name'], value: 'x' } }],
    })
    expect(patched.status).toBeGreaterThanOrEqual(400)
  })

  it('works on a store without drafts', async () => {
    const { signIn, host } = setup({}, { drafts: false })
    await signIn(101)
    expect(await host.resolveActors(['github:101'])).toMatchObject([{ name: 'Ada Lovelace' }])
  })
})

describe('options', () => {
  const base = { clientId: 'c', clientSecret: 's', secret: SECRET }
  it('requires allow rules', () => {
    expect(() => githubAuth({ ...base } as GithubAuthOptions)).toThrow(/allow/)
    expect(() => githubAuth({ ...base, allow: {} })).toThrow(/at least one rule/)
    expect(() => githubAuth({ ...base, allow: { teams: ['acme'] } })).toThrow(/org\/team-slug/)
    expect(() => githubAuth({ ...base, allow: { repository: 'acme/../x' } })).toThrow(/owner\/name/)
  })
  it('requires a long secret and https endpoints', () => {
    expect(() => githubAuth({ ...base, secret: 'short', allow: { users: ['a'] } })).toThrow(/32/)
    expect(() =>
      githubAuth({ ...base, allow: { users: ['a'] }, github: { url: 'http://ghe.example' } }),
    ).toThrow(/https/)
  })
  it('asks for the schema half', () => {
    expect(() =>
      createHost(
        {
          schema: defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string() } })] }),
          store: memoryStore(),
          plugins: [githubAuth({ ...base, allow: { users: ['a'] } })],
        },
        { mode: 'hosted' },
      ),
    ).toThrow(/@vandracms\/auth-github\/schema/)
  })
})

describe('safeReturn', () => {
  it('keeps paths and same-origin URLs only', () => {
    expect(safeReturn('/a?b#c', ORIGIN)).toBe('/a?b#c')
    expect(safeReturn(`${ORIGIN}/x`, ORIGIN)).toBe(`${ORIGIN}/x`)
    for (const bad of [
      '//x.example',
      '/\\x.example',
      '/\tx',
      'https://x.example',
      `https://user:pw@cms.example.com/`,
      'data:text/html,x',
      '',
    ])
      expect(safeReturn(bad, ORIGIN)).toBeUndefined()
  })
})
