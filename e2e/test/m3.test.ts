/**
 * M3 (spec section 12, "Ecosystem") end to end: the example project with the
 * M3 plugins on, run in modes A, C and D as `modes.test.ts` runs it.
 *
 * In every mode: content migrations with `vandra migrate` before the server
 * starts, read-only GraphQL answering what `/v1/query` answers, a translated
 * type with `documents.translations`, a signed webhook on publish, roles in
 * `system.permissions`, and the Studio built with the i18n plugin from
 * `vandra.studio.ts`. In the hosted modes: sign-in through OpenID Connect
 * against a fake provider on its own port, with roles from its groups, and
 * what an author may not do. Once: `vandra typegen` and `vandra build`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { verifyWebhook } from '@vandracms/webhooks/verify'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { fakeOidc } from '../../packages/auth-oidc/test/fake-oidc.ts'
import { copyProject, type Running, vandraOk } from './harness.ts'
import { MODES, TOKEN } from './modes.ts'

const WEBHOOK_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const VANDRA_SECRET = 'e2e-session-secret-of-at-least-32-characters'

/** Listens on 127.0.0.1 with a fetch-style handler. */
async function listen(
  handle: (request: Request) => Promise<Response>,
): Promise<{ origin: string; server: Server }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method!,
      headers: req.headers as Record<string, string>,
      ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
    })
    const response = await handle(request)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

// One provider for every mode. It answers on a real port, since the servers under test are other processes.
let idpServer: Server
let issuer: string
let idp: Awaited<ReturnType<typeof fakeOidc>>

// The webhook receiver: every delivery, verified.
let hookServer: Server
let hookUrl: string
const deliveries: { type: string; data: { id: string; documentType: string; type: string } }[] = []

beforeAll(async () => {
  let handle: (request: Request) => Promise<Response> = async () => new Response(null, { status: 503 })
  const listening = await listen((request) => handle(request))
  idpServer = listening.server
  issuer = listening.origin
  idp = await fakeOidc({ issuer, clientId: 'e2e', clientSecret: 'e2e-client-secret', now: Date.now })
  handle = (request) => idp.fetch(request.url, request)
  idp.add({ sub: 'ada', name: 'Ada', email: 'ada@acme.com', email_verified: true, groups: ['cms-editors'] })
  idp.add({
    sub: 'grace',
    name: 'Grace',
    email: 'grace@acme.com',
    email_verified: true,
    groups: ['cms-authors'],
  })
  idp.add({ sub: 'mallory', name: 'Mallory', email: 'mallory@evil.example', email_verified: true })

  const hooks = await listen(async (request) => {
    const body = await request.text()
    try {
      const { payload } = await verifyWebhook({ secret: WEBHOOK_SECRET, headers: request.headers, body })
      deliveries.push(payload as (typeof deliveries)[number])
      return new Response(null, { status: 204 })
    } catch {
      return new Response('bad signature', { status: 400 })
    }
  })
  hookServer = hooks.server
  hookUrl = `${hooks.origin}/hook`
})

afterAll(async () => {
  idpServer?.close()
  idpServer?.closeAllConnections()
  hookServer?.close()
  hookServer?.closeAllConnections()
})

/** Waits up to 10 seconds for a delivery that matches. */
async function delivery(match: (d: (typeof deliveries)[number]) => boolean) {
  for (let i = 0; i < 100; i++) {
    const found = deliveries.find(match)
    if (found) return found
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`No such delivery. Got: ${JSON.stringify(deliveries.map((d) => [d.type, d.data.id]))}`)
}

/** A migration file in the copy. It imports `vandra` the way a project's own migration does. */
const MIGRATION = `import { defineMigration } from 'vandra'

export default defineMigration({
  name: 'title-in-description',
  types: ['page'],
  up(doc) {
    return { ...doc, description: \`\${doc.title}: \${doc.description ?? ''}\`.trim() }
  },
})
`

for (const mode of MODES) {
  describe(`M3 in mode ${mode.name}`, () => {
    let project: Awaited<ReturnType<typeof copyProject>>
    let running: Running
    let cleanup: (() => Promise<void>) | undefined
    let api: string
    let migrateStatus = ''
    const hosted = mode.kind === 'hosted'

    /** A browser: a cookie jar, the server's origin on every request, no redirects followed. */
    function browser() {
      const jar = new Map<string, string>()
      async function go(url: string, init: RequestInit = {}) {
        const headers = new Headers(init.headers)
        if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
        if (init.method && init.method !== 'GET') headers.set('origin', running.origin)
        const response = await fetch(url, { ...init, headers, redirect: 'manual' })
        for (const cookie of response.headers.getSetCookie()) {
          const [pair, ...attributes] = cookie.split(';').map((part) => part.trim())
          const at = pair!.indexOf('=')
          if (attributes.some((a) => /^max-age=0$/i.test(a))) jar.delete(pair!.slice(0, at))
          else jar.set(pair!.slice(0, at), pair!.slice(at + 1))
        }
        return response
      }
      async function call<T = any>(name: string, input: unknown = {}): Promise<{ status: number; body: T }> {
        const response = await go(`${api}/v1/op/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
        return { status: response.status, body: (await response.json()) as T }
      }
      /** Signs in as `sub` at the fake provider and returns where the browser was sent back to. */
      async function signIn(sub: string) {
        const start = await go(
          `${api}/auth/oidc/start?return=${encodeURIComponent(`${mode.basePath}/studio/`)}`,
        )
        expect(start.status).toBe(303)
        const back = await idp.approve(start.headers.get('location')!, sub)
        const done = await go(back)
        expect(done.status).toBe(303)
        return done.headers.get('location')!
      }
      return { go, call, signIn, jar }
    }

    /** An editor: the admin token in hosted modes, the developer in mode A. */
    async function edit<T = any>(name: string, input: unknown = {}): Promise<T> {
      const response = await fetch(`${api}/v1/op/${name}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(hosted ? { authorization: `Bearer ${TOKEN}` } : {}),
        },
        body: JSON.stringify(input),
      })
      const body = await response.json()
      expect(response.status, JSON.stringify(body)).toBe(200)
      return body as T
    }

    async function graphql(query: string, headers: Record<string, string> = {}) {
      const response = await fetch(`${api}/plugins/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ query }),
      })
      const body = (await response.json()) as { data?: any; errors?: unknown[] }
      expect(response.status, JSON.stringify(body)).toBe(200)
      expect(body.errors).toBeUndefined()
      return body.data
    }

    beforeAll(async () => {
      project = await copyProject()
      await mkdir(path.join(project.dir, 'migrations'))
      await writeFile(path.join(project.dir, 'migrations', '2026-12-15-title-in-description.ts'), MIGRATION)
      const started = await mode.start(project.dir, {
        env: {
          WEBHOOK_URL: hookUrl,
          WEBHOOK_SECRET,
          ...(hosted
            ? {
                OIDC_ISSUER: issuer,
                OIDC_CLIENT_ID: 'e2e',
                OIDC_CLIENT_SECRET: 'e2e-client-secret',
                OIDC_DOMAINS: 'acme.com',
                OIDC_INSECURE_COOKIES: '1',
                VANDRA_SECRET,
              }
            : {}),
        },
        // Migrations run against the store before the server starts, as a deploy step would.
        async beforeLaunch(env) {
          const dry = await vandraOk(project.dir, ['migrate', '--dry-run'], env)
          expect(dry.stdout + dry.stderr).toContain('title-in-description')
          await vandraOk(project.dir, ['migrate'], env)
          migrateStatus = (await vandraOk(project.dir, ['migrate', '--status'], env)).stdout
        },
      })
      running = started.running
      cleanup = started.cleanup
      api = `${running.origin}${mode.basePath}`
    })

    afterAll(async () => {
      await running?.stop()
      await cleanup?.()
      await project?.remove()
    })

    test('ran the migration before starting, and records it', async () => {
      expect(migrateStatus).toContain('title-in-description')
      const { document } = (await (await fetch(`${api}/v1/documents/about`)).json()) as {
        document: { description: string }
      }
      expect(document.description).toBe('About: What this example shows.')
    })

    test('answers GraphQL with what /v1/query answers', async () => {
      const data = await graphql(
        '{ allPage(orderBy: [{ field: title, direction: ASC }]) { count items { _id title slug } } settings { title homepage { ... on Page { _id } } } }',
      )
      expect(data.allPage).toEqual({
        count: 2,
        items: [
          { _id: 'about', title: 'About', slug: 'about' },
          { _id: 'home', title: 'Home', slug: 'home' },
        ],
      })
      expect(data.settings).toEqual({ title: 'Vandra example', homepage: { _id: 'home' } })
    })

    test('translates a document, publishes it, and sends a signed webhook', async () => {
      await edit('documents.create', {
        type: 'news',
        id: 'launch',
        document: { title: 'We launched' },
      })
      await edit('documents.publish', { documents: [{ id: 'launch' }] })
      const published = await delivery((d) => d.type === 'document.published' && d.data.id === 'launch')
      expect(published.data.documentType).toBe('news')

      const created = await edit<{ document: { _id: string } }>('documents.createTranslation', {
        id: 'launch',
        locale: 'de',
        document: { title: 'Wir sind live' },
      })
      const status = await edit<{ localization: string; sourceLocale: string; locales: any[] }>(
        'documents.translations',
        { id: 'launch' },
      )
      expect(status.localization).toBe('document')
      expect(status.sourceLocale).toBe('en')
      expect(status.locales.map((l) => [l.locale, l.exists])).toEqual([
        ['en', true],
        ['de', true],
      ])
      expect(status.locales[1].id).toBe(created.document._id)
      await delivery((d) => d.type === 'document.created' && d.data.id === created.document._id)

      // Published content in German, through GraphQL.
      await edit('documents.publish', { documents: [{ id: created.document._id }] })
      const data = await graphql('{ allNews(locale: "de") { items { title _locale } } }')
      expect(data.allNews.items).toEqual([{ title: 'Wir sind live', _locale: 'de' }])
    })

    test('serves the Studio built with the plugins of vandra.studio.ts', async () => {
      const page = await fetch(`${api}/studio/`)
      expect(page.status).toBe(200)
      const html = await page.text()
      const scripts = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => m[1]!)
      expect(scripts.length).toBeGreaterThan(0)
      let code = ''
      for (const src of scripts) code += await (await fetch(new URL(src, `${api}/studio/`))).text()
      // The i18n plugin's rail screen and tab are in the build.
      expect(code).toContain('translations-tool')
    })

    if (mode.kind === 'local') {
      test('runs the developer as an admin under the role plugin', async () => {
        const { actor, permissions } = await edit<{ actor: { roles: string[] }; permissions: string[] }>(
          'system.permissions',
        )
        expect(actor.roles).toEqual(['admin'])
        expect(permissions).toContain('documents.publish')
      })
    }

    if (hosted) {
      test('signs in through OpenID Connect, with roles from the provider groups', async () => {
        const ada = browser()
        expect(await ada.signIn('ada')).toBe(`${mode.basePath}/studio/`)
        const { body } = await ada.call('system.permissions')
        expect(body.actor.id).toBe('oidc:ada')
        expect(body.actor.roles).toEqual(['editor'])
        expect(body.permissions).toContain('documents.publish')
        expect(body.permissions).not.toContain('authToken.manage')
      })

      test('lets an author write drafts but not publish them', async () => {
        const grace = browser()
        await grace.signIn('grace')
        const { body } = await grace.call('system.permissions')
        expect(body.actor.roles).toEqual(['author'])
        expect(body.permissions).not.toContain('documents.publish')
        const draft = await grace.call('documents.create', {
          type: 'news',
          id: 'by-grace',
          document: { title: 'A draft' },
        })
        expect(draft.status, JSON.stringify(draft.body)).toBe(200)
        const publish = await grace.call('documents.publish', { documents: [{ id: 'by-grace' }] })
        expect(publish.status).toBe(403)
        // Signing out ends the session.
        expect((await grace.go(`${api}/auth/oidc/logout`, { method: 'POST' })).status).toBe(204)
        expect((await grace.call('system.permissions')).body.actor.anonymous).toBe(true)
      })

      test('refuses someone the allow rules do not name', async () => {
        const mallory = browser()
        expect(await mallory.signIn('mallory')).toContain('vandra-login-error=not_allowed')
        expect(mallory.jar.size).toBe(0)
      })

      test('keeps drafts out of anonymous GraphQL reads', async () => {
        // English versions: the published launch item and the author's draft.
        const drafts = '{ allNews(perspective: DRAFT) { count } }'
        const asEditor = await graphql(drafts, { authorization: `Bearer ${TOKEN}` })
        expect(asEditor.allNews.count).toBe(2)
        const anonymous = await fetch(`${api}/plugins/graphql`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: drafts }),
        })
        const refused = (await anonymous.json()) as { data: null; errors: { extensions: { code: string } }[] }
        expect(refused.data).toBeNull()
        expect(refused.errors[0]!.extensions.code).toBe('unauthenticated')
        expect((await graphql('{ allNews { count } }')).allNews.count).toBe(1)
      })
    }
  })
}

describe('project commands', () => {
  let project: Awaited<ReturnType<typeof copyProject>>
  beforeAll(async () => {
    project = await copyProject()
  })
  afterAll(async () => project?.remove())

  test('vandra typegen writes the schema types, and --check passes on them', async () => {
    await vandraOk(project.dir, ['typegen'])
    const types = await readFile(path.join(project.dir, 'vandra.types.d.ts'), 'utf8')
    expect(types).toContain('news')
    expect(types).toContain('page')
    await vandraOk(project.dir, ['typegen', '--check'])
  })

  test('vandra build writes the Studio with its plugins as static files', async () => {
    await vandraOk(project.dir, ['build', '--out', 'dist/studio'])
    const out = path.join(project.dir, 'dist', 'studio')
    const html = await readFile(path.join(out, 'index.html'), 'utf8')
    const src = /src="([^"]+\.js)"/.exec(html)?.[1]
    expect(src).toBeTruthy()
    const code = await readFile(path.join(out, src!.replace(/^\.?\//, '')), 'utf8')
    expect(code).toContain('translations-tool')
  })
})
