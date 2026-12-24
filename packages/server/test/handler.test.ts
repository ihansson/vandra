import { createClient } from '@vandracms/client'
import { encodeQuery } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { cacheTags, createHandler } from '../src/index.js'
import { EDITOR_TOKEN, LOCAL, makeConfig, post, schema } from './fixtures.js'

const quiet = { onError: () => {} }

function local(options: Parameters<typeof makeConfig>[0] = {}) {
  return createHandler(makeConfig(options), { mode: 'local', ...quiet })
}

function hosted(options: Parameters<typeof makeConfig>[0] = {}) {
  return createHandler(makeConfig({ auth: true, ...options }), { mode: 'hosted', ...quiet })
}

const editorHeaders = { Authorization: `Bearer ${EDITOR_TOKEN}` }

async function seed(handler: ReturnType<typeof createHandler>, headers: Record<string, string> = {}) {
  const create = await handler(
    post(
      `${LOCAL}/v1/op/documents.create`,
      { type: 'person', id: 'ada', document: { name: 'Ada' } },
      headers,
    ),
  )
  expect(create.status).toBe(200)
  await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'ada' }] }, headers))
  await handler(
    post(
      `${LOCAL}/v1/op/documents.create`,
      { type: 'post', id: 'p1', document: { title: 'Hello', author: { _ref: 'ada' } } },
      headers,
    ),
  )
  await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'p1' }] }, headers))
}

describe('routes', () => {
  it('runs an operation at POST /v1/op/<name> and answers with its output', async () => {
    const handler = local()
    const response = await handler(post(`${LOCAL}/v1/op/system.info`, {}))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const info = await response.json()
    expect(info).toMatchObject({ mode: 'local', actor: { id: 'local' } })
  })

  it('answers failures with the error shape and the code’s status', async () => {
    const handler = local()
    const bad = await handler(post(`${LOCAL}/v1/op/documents.create`, { type: 'nope', document: {} }))
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toMatchObject({ code: 'validation' })

    const missing = await handler(post(`${LOCAL}/v1/op/nothing.here`, {}))
    expect(missing.status).toBe(404)
    expect((await missing.json()).error.code).toBe('not_found')

    const route = await handler(new Request(`${LOCAL}/v2/anything`))
    expect(route.status).toBe(404)
    expect((await route.json()).error.code).toBe('not_found')

    const method = await handler(new Request(`${LOCAL}/v1/op/system.info`))
    expect(method.status).toBe(405)
    expect(method.headers.get('allow')).toBe('POST')

    const broken = await handler(
      new Request(`${LOCAL}/v1/op/system.info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      }),
    )
    expect(broken.status).toBe(400)
  })

  it('serves published queries on GET with cache tags and an ETag, and answers If-None-Match with 304', async () => {
    const handler = local()
    await seed(handler)
    const q = encodeQuery({ from: 'post', select: { title: true, author: { name: true } } })
    const first = await handler(new Request(`${LOCAL}/v1/query?q=${q}`))
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ items: [{ title: 'Hello', author: { name: 'Ada' } }] })
    const tags = first.headers.get('vandra-cache-tags')!
    expect(tags.split(', ')).toEqual(expect.arrayContaining(['type:post', 'type:person']))
    const etag = first.headers.get('etag')!
    expect(etag).toMatch(/^W\/"/)

    const again = await handler(
      new Request(`${LOCAL}/v1/query?q=${q}`, { headers: { 'If-None-Match': etag } }),
    )
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')

    await handler(
      post(`${LOCAL}/v1/op/documents.patch`, {
        id: 'p1',
        patch: [{ set: { path: ['title'], value: 'Changed' } }],
      }),
    )
    await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'p1' }] }))
    const changed = await handler(
      new Request(`${LOCAL}/v1/query?q=${q}`, { headers: { 'If-None-Match': etag } }),
    )
    expect(changed.status).toBe(200)
  })

  it('takes any query on POST /v1/query and never marks it cacheable', async () => {
    const handler = local()
    await seed(handler)
    const response = await handler(
      post(`${LOCAL}/v1/query`, { from: 'post', perspective: 'draft', count: true }),
    )
    expect(response.status).toBe(200)
    expect((await response.json()).count).toBe(1)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('etag')).toBeNull()
  })

  it('refuses a q that is not base64url JSON', async () => {
    const response = await local()(new Request(`${LOCAL}/v1/query?q=not*json`))
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('invalid_query')
  })

  it('serves GET /v1/documents/:id in the published perspective, tagged by id', async () => {
    const handler = local()
    await handler(
      post(`${LOCAL}/v1/op/documents.create`, { type: 'person', id: 'ada', document: { name: 'Ada' } }),
    )
    const draftOnly = await handler(new Request(`${LOCAL}/v1/documents/ada`))
    expect(await draftOnly.json()).toEqual({ document: null })
    expect(draftOnly.headers.get('vandra-cache-tags')).toBe('id:ada')

    await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'ada' }] }))
    const published = await handler(new Request(`${LOCAL}/v1/documents/ada`))
    expect((await published.json()).document).toMatchObject({ _id: 'ada', name: 'Ada' })
    expect(published.headers.get('vandra-cache-tags')).toBe('type:person, id:ada')
  })

  it('answers below basePath only', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', basePath: '/cms/', ...quiet })
    expect((await handler(post(`${LOCAL}/cms/v1/op/system.info`, {}))).status).toBe(200)
    expect((await handler(post(`${LOCAL}/v1/op/system.info`, {}))).status).toBe(404)
    expect((await handler(post(`${LOCAL}/cmsx/v1/op/system.info`, {}))).status).toBe(404)
  })

  it('works with @vandracms/client over HTTP', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', basePath: '/cms', ...quiet })
    const client = createClient<typeof schema>({
      url: `${LOCAL}/cms`,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        handler(new Request(input, init))) as typeof fetch,
    })
    await client.documents.create({ type: 'person', id: 'ada', document: { name: 'Ada' } })
    await client.documents.publish({ documents: [{ id: 'ada' }] })
    const people = await client.from('person').select({ name: true })
    expect(people).toEqual([{ name: 'Ada' }])
    const got = await client.documents.get({ id: 'ada' })
    expect(got.document).toMatchObject({ name: 'Ada' })
    const up = await client.assets.upload({ filename: 'a.txt', body: new TextEncoder().encode('hello') })
    expect(up.asset).toMatchObject({ filename: 'a.txt', mimeType: 'text/plain', size: 5 })
    await expect(client.documents.publish({ documents: [{ id: 'missing' }] })).rejects.toMatchObject({
      code: 'not_found',
    })
  })
})

describe('access and actors', () => {
  it('runs requests no plugin recognises as anonymous on a hosted server', async () => {
    const handler = hosted()
    const info = await (await handler(post(`${LOCAL}/v1/op/system.info`, {}))).json()
    expect(info.actor).toMatchObject({ id: 'anonymous', anonymous: true })
    expect(info.logins).toEqual([{ plugin: 'auth-test', label: 'Sign in', start: '/auth/test/start' }])

    const write = await handler(
      post(`${LOCAL}/v1/op/documents.create`, { type: 'person', document: { name: 'Eve' } }),
    )
    expect(write.status).toBe(401)

    const drafts = await handler(post(`${LOCAL}/v1/query`, { from: 'person', perspective: 'draft' }))
    expect(drafts.status).toBe(401)
  })

  it('answers wrong credentials with 401 and right ones as the plugin’s actor', async () => {
    const handler = hosted()
    const wrong = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Authorization: 'Bearer nope' }))
    expect(wrong.status).toBe(401)
    const right = await (await handler(post(`${LOCAL}/v1/op/system.info`, {}, editorHeaders))).json()
    expect(right.actor).toMatchObject({ id: 'test:editor' })
  })

  it('applies read rules to queries: drafts never reach a reader without the permission', async () => {
    const handler = hosted()
    await handler(
      post(
        `${LOCAL}/v1/op/documents.create`,
        { type: 'person', id: 'ada', document: { name: 'Ada' } },
        editorHeaders,
      ),
    )
    const q = encodeQuery({ from: 'person', count: true })
    const anonymous = await (await handler(new Request(`${LOCAL}/v1/query?q=${q}`))).json()
    expect(anonymous).toEqual({ items: [], count: 0 })
    const draft = encodeQuery({ from: 'person', perspective: 'draft' })
    const asEditor = await handler(new Request(`${LOCAL}/v1/query?q=${draft}`, { headers: editorHeaders }))
    expect((await asEditor.json()).items).toHaveLength(1)
    expect(asEditor.headers.get('cache-control')).toBe('no-store')
  })

  it('marks reads with credentials private and anonymous ones with the configured Cache-Control', async () => {
    const handler = createHandler(makeConfig({ auth: true }), {
      mode: 'hosted',
      cacheControl: 's-maxage=60',
      ...quiet,
    })
    const q = encodeQuery({ from: 'person' })
    const anonymous = await handler(new Request(`${LOCAL}/v1/query?q=${q}`))
    expect(anonymous.headers.get('cache-control')).toBe('s-maxage=60')
    expect(anonymous.headers.get('vary')).toContain('Authorization')
    const signedIn = await handler(new Request(`${LOCAL}/v1/query?q=${q}`, { headers: editorHeaders }))
    expect(signedIn.headers.get('cache-control')).toBe('private, s-maxage=60')
  })

  it('refuses every read from anonymous callers on a private site', async () => {
    const handler = hosted({ publicRead: false })
    const response = await handler(new Request(`${LOCAL}/v1/documents/ada`))
    expect(response.status).toBe(401)
    // A conditional request is refused like any other, so nobody outside can watch the tag.
    for (const path of ['/v1/documents/ada', `/v1/query?q=${encodeQuery({ from: 'post' })}`]) {
      const conditional = await handler(new Request(`${LOCAL}${path}`, { headers: { 'If-None-Match': '*' } }))
      expect(conditional.status).toBe(401)
      expect(conditional.headers.get('etag')).toBeNull()
    }
  })

  it('passes /auth/ paths to the plugin that owns them, for every method', async () => {
    const handler = hosted()
    const get = await handler(new Request(`${LOCAL}/auth/test/start`))
    expect(await get.json()).toEqual({ method: 'GET' })
    const postResponse = await handler(new Request(`${LOCAL}/auth/test/start`, { method: 'POST', body: 'x' }))
    expect(await postResponse.json()).toEqual({ method: 'POST' })
    expect((await handler(new Request(`${LOCAL}/auth/other`))).status).toBe(404)
  })

  it('refuses to build a hosted handler without an auth plugin', () => {
    expect(() => createHandler(makeConfig(), { mode: 'hosted' })).toThrow(/auth plugin/)
  })
})

describe('request rules', () => {
  it('only answers a local server at localhost', async () => {
    const handler = local()
    const rebound = await handler(post('http://evil.example:4321/v1/op/system.info', {}))
    expect(rebound.status).toBe(403)
    expect((await handler(post('http://127.0.0.1:4321/v1/op/system.info', {}))).status).toBe(200)
    expect((await handler(post('http://[::1]:4321/v1/op/system.info', {}))).status).toBe(200)
    const allowed = createHandler(makeConfig(), { mode: 'local', allowedHosts: ['cms.test'], ...quiet })
    expect((await allowed(post('http://cms.test/v1/op/system.info', {}))).status).toBe(200)
  })

  it('needs a JSON body on POST, which a plain form cannot send', async () => {
    const handler = local()
    const form = await handler(
      new Request(`${LOCAL}/v1/op/documents.create`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ type: 'person', document: { name: 'x' } }),
      }),
    )
    expect(form.status).toBe(415)
  })

  it('refuses other origins, unless listed, and lets Authorization through', async () => {
    const handler = local({ origins: ['https://site.example'] })
    const other = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Origin: 'https://evil.example' }))
    expect(other.status).toBe(403)
    const own = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Origin: LOCAL }))
    expect(own.status).toBe(200)
    const listed = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Origin: 'https://site.example' }))
    expect(listed.status).toBe(200)
    expect(listed.headers.get('access-control-allow-origin')).toBe('https://site.example')
    expect(listed.headers.get('access-control-expose-headers')).toContain('Vandra-Cache-Tags')

    const token = hosted()
    const withToken = await token(
      post(`${LOCAL}/v1/op/system.info`, {}, { Origin: 'https://evil.example', ...editorHeaders }),
    )
    expect(withToken.status).toBe(200)
    expect(withToken.headers.get('access-control-allow-origin')).toBeNull()

    // The header exempts a request only where it is what signs the caller in:
    // not on a local server, and not beside a cookie.
    const localWithHeader = await handler(
      post(`${LOCAL}/v1/op/system.info`, {}, { Origin: 'https://evil.example', ...editorHeaders }),
    )
    expect(localWithHeader.status).toBe(403)
    const withCookie = await token(
      post(
        `${LOCAL}/v1/op/system.info`,
        {},
        { Origin: 'https://evil.example', Cookie: 'session=x', ...editorHeaders },
      ),
    )
    expect(withCookie.status).toBe(403)
  })

  it('needs an Origin on requests that carry a cookie', async () => {
    const handler = hosted()
    const response = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Cookie: 'session=x' }))
    expect(response.status).toBe(403)
  })

  it('answers CORS preflights for listed origins only', async () => {
    const handler = local({ origins: ['https://site.example'] })
    const ok = await handler(
      new Request(`${LOCAL}/v1/query`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://site.example', 'Access-Control-Request-Method': 'POST' },
      }),
    )
    expect(ok.status).toBe(204)
    expect(ok.headers.get('access-control-allow-headers')).toContain('Vandra-Upload')
    const no = await handler(
      new Request(`${LOCAL}/v1/query`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
    )
    expect(no.status).toBe(403)
    expect(no.headers.get('access-control-allow-origin')).toBeNull()
  })
})

describe('cacheTags', () => {
  it('adds the targets of followed references, the asset type, and returned ids', () => {
    const tags = cacheTags(schema, {
      query: { from: 'post', select: { title: true, author: { name: true, photo: true } } },
      result: { items: [{ _id: 'p1', author: { _id: 'ada', _type: 'person' } }] },
    })
    expect(tags).toEqual(['type:person', 'type:post', 'type:vandra.asset', 'id:ada', 'id:p1'])
  })

  it('does not add a reference target when the reference is not followed', () => {
    expect(
      cacheTags(schema, { query: { from: 'post', select: { author: true } }, result: { items: [] } }),
    ).toEqual(['type:post'])
  })
})

describe('an in-process host', () => {
  it('is refused, since it is for code that passes its own actor', async () => {
    const { createHost } = await import('@vandracms/core')
    const { memoryStore } = await import('@vandracms/store-memory')
    expect(() => createHandler(createHost({ schema, store: memoryStore() }, { mode: 'in-process' }))).toThrow(
      /in-process host serves no requests/,
    )
  })
})
