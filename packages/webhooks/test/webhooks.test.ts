import { type Actor, createHost, defineSchema, defineType, f, VandraError } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import {
  changesPublished,
  type EndpointOptions,
  generateSecret,
  memoryOutbox,
  storeOutbox,
  type WebhooksOptions,
  webhooks,
} from '../src/index.js'
import { DELIVERY_TYPE, webhooksSchema } from '../src/schema.js'
import { signatureHeaders, verifyWebhook, WebhookVerificationError } from '../src/signature.js'

const post = defineType({ name: 'post', fields: { title: f.string().required() } })
const schema = defineSchema({ types: [post] })
const schemaWithOutbox = defineSchema({ types: [post], plugins: [webhooksSchema()] })
const editor: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }
const SECRET = generateSecret()

interface Received {
  url: string
  headers: Record<string, string>
  body: string
}

/** A receiver that records requests and answers with the next status in `statuses` (then 200). */
function receiver(statuses: Array<number | 'timeout' | 'down'> = []) {
  const received: Received[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    received.push({ url, headers, body: String(init.body) })
    const next = statuses.shift() ?? 200
    if (next === 'down') throw new TypeError('fetch failed')
    if (next === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError')
    return new Response('ok', { status: next })
  }) as unknown as typeof globalThis.fetch
  return { received, fetch }
}

function setup(
  options: {
    endpoints?: EndpointOptions[]
    statuses?: Array<number | 'timeout' | 'down'>
  } & Partial<WebhooksOptions> = {},
  drafts = true,
) {
  let now = Date.parse('2026-12-15T10:00:00.000Z')
  const target = receiver(options.statuses)
  const store = memoryStore({ capabilities: { drafts } })
  const { endpoints, statuses: _statuses, ...rest } = options
  const outbox = rest.outbox === undefined ? memoryOutbox() : rest.outbox
  const plugin = webhooks({
    endpoints: endpoints ?? [{ name: 'site', url: 'https://hooks.example.com/vandra', secret: SECRET }],
    fetch: target.fetch,
    now: () => now,
    retryTimer: false,
    ...rest,
    outbox,
  })
  const host = createHost(
    { schema: outbox.kind === 'store' ? schemaWithOutbox : schema, store, plugins: [plugin] },
    { mode: 'local', now: () => now },
  )
  const call = (name: string, input: unknown, actor: Actor = editor) => host.core.call(name, input, { actor })
  const advance = (seconds: number) => {
    now += seconds * 1000
  }
  return { host, store, call, advance, outbox, ...target, time: () => now }
}

const payload = (request: Received) => JSON.parse(request.body)

describe('signatures', () => {
  it('signs in the Standard Webhooks form and verifies', async () => {
    const at = Date.parse('2026-12-15T10:00:00Z')
    const headers = await signatureHeaders(SECRET, 'whd-1', '{"a":1}', at)
    expect(headers['webhook-id']).toBe('whd-1')
    expect(headers['webhook-timestamp']).toBe(String(at / 1000))
    expect(headers['webhook-signature']).toMatch(/^v1,[A-Za-z0-9+/]+=*$/)
    const verified = await verifyWebhook({ secret: SECRET, headers, body: '{"a":1}', now: at })
    expect(verified).toEqual({ id: 'whd-1', timestamp: at / 1000, payload: { a: 1 } })
  })

  it('matches the Standard Webhooks reference vector', async () => {
    // The public test vector from the Standard Webhooks specification's test
    // suite, not a real secret. Assembled at run time so secret scanners do
    // not take it for a leaked one.
    const secret = ['whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'].join('_')
    const headers = await signatureHeaders(
      secret,
      'msg_p5jXN8AQM9LWM0D4loKWxJek',
      '{"test": 2432232314}',
      1614265330 * 1000,
    )
    expect(headers['webhook-signature']).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
  })

  it('refuses a wrong secret, an altered body, an old timestamp and missing headers', async () => {
    const at = Date.now()
    const headers = await signatureHeaders(SECRET, 'whd-1', '{}', at)
    const fails = (options: Partial<Parameters<typeof verifyWebhook>[0]>) =>
      expect(
        verifyWebhook({ secret: SECRET, headers, body: '{}', now: at, ...options }),
      ).rejects.toBeInstanceOf(WebhookVerificationError)
    await fails({ secret: generateSecret() })
    await fails({ body: '{ }' })
    await fails({ now: at + 301_000 })
    await fails({ headers: { 'webhook-id': 'whd-1' } })
    await fails({ headers: { ...headers, 'webhook-signature': 'v1,AAAA' } })
  })

  it('signs with every secret while rotating, and accepts any', async () => {
    const next = generateSecret()
    const headers = await signatureHeaders([next, SECRET], 'whd-1', '{}')
    expect(headers['webhook-signature']!.split(' ')).toHaveLength(2)
    await expect(verifyWebhook({ secret: SECRET, headers, body: '{}' })).resolves.toBeTruthy()
    await expect(verifyWebhook({ secret: [next], headers, body: '{}' })).resolves.toBeTruthy()
  })

  it('takes plain secrets of 32 characters or more', async () => {
    const plain = 'p'.repeat(32)
    const headers = await signatureHeaders(plain, 'whd-1', '{}')
    await expect(verifyWebhook({ secret: plain, headers, body: '{}' })).resolves.toBeTruthy()
    await expect(signatureHeaders('short', 'whd-1', '{}')).rejects.toThrow('at least 32 characters')
  })
})

describe('config', () => {
  const refuses = (endpoint: Partial<EndpointOptions>, text: string) => {
    try {
      webhooks({
        endpoints: [
          { name: 'a', url: 'https://x.example.com/', secret: SECRET, ...endpoint } as EndpointOptions,
        ],
      })
    } catch (error) {
      expect(error).toBeInstanceOf(VandraError)
      expect((error as Error).message).toContain(text)
      return
    }
    throw new Error('Expected it to throw.')
  }

  it('checks each endpoint at startup', () => {
    refuses({ url: 'http://x.example.com/' }, 'must use https')
    refuses({ url: 'not a url' }, 'is not one')
    refuses({ url: 'https://user:pw@x.example.com/' }, 'user name or password')
    refuses({ secret: undefined as never }, 'needs a "secret"')
    refuses({ secret: 'short' }, 'at least 32 characters')
    refuses({ name: 'Bad Name' }, 'lowercase letters')
    refuses({ events: ['document.saved' as never] }, 'not one of')
    refuses({ headers: { 'Webhook-Signature': 'x' } }, 'which the plugin sets')
    expect(() =>
      webhooks({
        endpoints: [
          { name: 'a', url: 'https://x.example.com/', secret: false },
          { name: 'a', url: 'https://y.example.com/', secret: false },
        ],
      }),
    ).toThrow('listed twice')
    expect(() =>
      webhooks({ endpoints: [{ name: 'a', url: 'http://localhost:3000/hook', secret: false }] }),
    ).not.toThrow()
  })

  it('needs the schema half only with a store outbox', () => {
    const store = memoryStore()
    expect(() =>
      createHost(
        { schema, store, plugins: [webhooks({ endpoints: [], outbox: storeOutbox(store) })] },
        { mode: 'local' },
      ),
    ).toThrow("import { webhooksSchema } from '@vandracms/webhooks/schema'")
    expect(() =>
      createHost({ schema, store, plugins: [webhooks({ endpoints: [] })] }, { mode: 'local' }),
    ).not.toThrow()
  })
})

describe('delivery', () => {
  it('sends a signed event for each change before the call resolves', async () => {
    const { call, received, time } = setup()
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(received).toHaveLength(1)
    const [request] = received
    expect(request!.url).toBe('https://hooks.example.com/vandra')
    expect(request!.headers['content-type']).toBe('application/json')
    const verified = await verifyWebhook({
      secret: SECRET,
      headers: request!.headers,
      body: request!.body,
      now: time(),
    })
    expect(verified.id).toMatch(/^whd-[0-9a-z]{20}$/)
    expect(verified.payload).toMatchObject({
      type: 'document.created',
      timestamp: '2026-12-15T10:00:00.000Z',
      data: {
        id: 'hello',
        documentType: 'post',
        operation: 'documents.create',
        actor: editor.id,
        before: { draft: null, published: null },
        after: { published: null, draft: { title: 'Hello' } },
      },
    })

    await call('documents.publish', { documents: [{ id: 'hello' }] })
    expect(payload(received[1]!)).toMatchObject({
      type: 'document.published',
      data: { after: { draft: null, published: { title: 'Hello' } } },
    })
  })

  it('filters by event, type, published changes and a function', async () => {
    const { call, received } = setup({
      endpoints: [
        { name: 'rebuild', url: 'https://build.example.com/hook/abc', secret: false, publishedOnly: true },
        { name: 'deletes', url: 'https://a.example.com/', secret: SECRET, events: ['document.deleted'] },
        { name: 'none', url: 'https://b.example.com/', secret: SECRET, types: ['page'] },
        {
          name: 'hello',
          url: 'https://c.example.com/',
          secret: SECRET,
          filter: (event) => event.id === 'hello',
        },
      ],
    })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    await call('documents.create', { type: 'post', id: 'other', document: { title: 'Other' } })
    await call('documents.publish', { documents: [{ id: 'hello' }] })
    await call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Hi' } }] })
    await call('documents.delete', { id: 'hello' })
    const to = (host: string) =>
      received.filter((one) => new URL(one.url).host === host).map((one) => payload(one).type)
    // The unsigned endpoint is told once for each operation, with the changes listed.
    expect(to('build.example.com')).toEqual(['documents.changed', 'documents.changed'])
    expect(
      received
        .filter((one) => new URL(one.url).host === 'build.example.com')
        .map((one) => payload(one).data.changes.map((change: { type: string }) => change.type)),
    ).toEqual([['document.published'], ['document.deleted']])
    expect(to('a.example.com')).toEqual(['document.deleted'])
    expect(to('b.example.com')).toEqual([])
    expect(to('c.example.com')).toEqual([
      'document.created',
      'document.published',
      'document.updated',
      'document.deleted',
    ])
    // An unsigned endpoint still gets the id, for idempotency.
    const unsigned = received.find((one) => one.url.startsWith('https://build'))!
    expect(unsigned.headers['webhook-id']).toMatch(/^whd-/)
    expect(unsigned.headers['webhook-signature']).toBeUndefined()
  })

  it('sends an unsigned endpoint one request for an operation that changes several documents', async () => {
    const { call, received, outbox } = setup({
      endpoints: [
        { name: 'rebuild', url: 'https://build.example.com/hook', secret: false, publishedOnly: true },
        { name: 'search', url: 'https://search.example.com/', secret: SECRET, publishedOnly: true },
        { name: 'each', url: 'https://each.example.com/', secret: false, publishedOnly: true, batch: false },
        {
          name: 'signed',
          url: 'https://signed.example.com/',
          secret: SECRET,
          events: ['document.published'],
          batch: true,
        },
      ],
    })
    for (const id of ['a', 'b', 'c'])
      await call('documents.create', { type: 'post', id, document: { title: id } })
    expect(received).toEqual([])
    await call('documents.publish', { documents: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] })
    const to = (host: string) => received.filter((one) => new URL(one.url).host === host)

    expect(to('build.example.com')).toHaveLength(1)
    expect(payload(to('build.example.com')[0]!)).toMatchObject({
      type: 'documents.changed',
      data: {
        operation: 'documents.publish',
        actor: 'github:1',
        changes: [
          { type: 'document.published', id: 'a', after: { published: { title: 'a' } } },
          { type: 'document.published', id: 'b' },
          { type: 'document.published', id: 'c' },
        ],
      },
    })
    // A signed endpoint keeps one event for each request, unless it asks for the list.
    expect(to('search.example.com').map((one) => payload(one).data.id)).toEqual(['a', 'b', 'c'])
    expect(to('each.example.com')).toHaveLength(3)
    expect(to('signed.example.com')).toHaveLength(1)
    const signed = to('signed.example.com')[0]!
    await expect(
      verifyWebhook({
        secret: SECRET,
        headers: signed.headers,
        body: signed.body,
        now: Date.parse('2026-12-15T10:00:00.000Z'),
      }),
    ).resolves.toMatchObject({
      payload: { type: 'documents.changed' },
    })
    const logged = await outbox!.list({ endpoint: 'rebuild', limit: 10 })
    expect(logged).toMatchObject([{ event: 'documents.changed', documentId: 'a', status: 'delivered' }])
  })

  it('treats every write as published on a store without drafts', async () => {
    const { call, received } = setup(
      {
        endpoints: [
          { name: 'rebuild', url: 'https://build.example.com/', secret: false, publishedOnly: true },
        ],
      },
      false,
    )
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    await call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Hi' } }] })
    expect(received.map((one) => payload(one).data.changes[0].type)).toEqual([
      'document.created',
      'document.updated',
    ])
    expect(
      changesPublished({ before: { draft: null, published: null }, after: { draft: null, published: null } }),
    ).toBe(false)
  })

  it('sends only the event with include: summary', async () => {
    const { call, received } = setup({
      endpoints: [{ name: 'site', url: 'https://a.example.com/', secret: SECRET, include: 'summary' }],
    })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    const { data } = payload(received[0]!)
    expect(data).toMatchObject({ id: 'hello', documentType: 'post', type: 'document.created' })
    expect(data.before).toBeUndefined()
    expect(data.after).toBeUndefined()
  })

  it('leaves out plugin and core types unless listed', async () => {
    const { call, received, store } = setup({
      endpoints: [{ name: 'site', url: 'https://a.example.com/', secret: SECRET }],
    })
    await call('assets.upload', { filename: 'a.txt', mimeType: 'text/plain' }).catch(() => {})
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(received.map((one) => payload(one).data.documentType)).toEqual(['post'])
    expect(store.name).toBeTruthy()
  })

  it('retries a failed attempt with the same id and body, then gives up', async () => {
    const { call, received, advance, outbox } = setup({
      statuses: [500, 'down', 'timeout'],
      retryDelays: [10, 60],
    })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(received).toHaveLength(1)
    let [delivery] = await outbox.list({ limit: 10 })
    expect(delivery).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastStatus: 500,
      lastError: 'The receiver answered 500.',
      nextAttemptAt: '2026-12-15T10:00:10.000Z',
    })

    // Not due yet.
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 0, morePending: true })
    advance(10)
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 1, retrying: 1 })
    ;[delivery] = await outbox.list({ limit: 10 })
    expect(delivery).toMatchObject({ attempts: 2, lastError: 'fetch failed' })
    expect(delivery!.lastStatus).toBeUndefined()

    advance(60)
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 1, failed: 1, morePending: false })
    ;[delivery] = await outbox.list({ limit: 10 })
    expect(delivery).toMatchObject({
      status: 'failed',
      attempts: 3,
      lastError: 'The receiver did not answer in time.',
    })

    expect(new Set(received.map((one) => one.headers['webhook-id'])).size).toBe(1)
    expect(new Set(received.map((one) => one.body)).size).toBe(1)
    // Each attempt is signed at its own time.
    expect(new Set(received.map((one) => one.headers['webhook-timestamp'])).size).toBe(3)
  })

  it('redelivers a failed delivery on request', async () => {
    const { call, received } = setup({ statuses: [500], retryDelays: [] })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    const { deliveries } = (await call('webhooks.deliveries', { status: 'failed' })) as {
      deliveries: Array<{ id: string; status: string }>
    }
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).not.toHaveProperty('body')
    const { delivery } = (await call('webhooks.redeliver', { id: deliveries[0]!.id })) as {
      delivery: { status: string; attempts: number }
    }
    expect(delivery).toMatchObject({ status: 'delivered', attempts: 1 })
    expect(received).toHaveLength(2)
    await expect(call('webhooks.redeliver', { id: 'whd-missing' })).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('returns before sending in background mode, with the delivery already recorded', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const sent: string[] = []
    const fetch = (async (_url: string, init: RequestInit) => {
      await gate
      sent.push(String(init.body))
      return new Response(null, { status: 204 })
    }) as unknown as typeof globalThis.fetch
    const { call, outbox } = setup({ delivery: 'background', fetch })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(sent).toHaveLength(0)
    expect((await outbox.list({ limit: 10 }))[0]).toMatchObject({ status: 'pending', attempts: 0 })
    // A scheduled run meanwhile does not send it a second time.
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 0 })
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent).toHaveLength(1)
    expect((await outbox.list({ limit: 10 }))[0]).toMatchObject({ status: 'delivered', lastStatus: 204 })
  })

  it('picks up a delivery a stopped process left behind once its lease ends', async () => {
    let calls = 0
    const fetch = (() => {
      calls++
      // The first attempt never finishes, as if the process stopped mid-request.
      return calls === 1 ? new Promise(() => {}) : Promise.resolve(new Response('ok'))
    }) as unknown as typeof globalThis.fetch
    const { call, advance, outbox } = setup({ delivery: 'background', fetch })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 0 })
    advance(36)
    expect(await call('webhooks.deliver', {})).toMatchObject({ attempted: 1, delivered: 1 })
    expect(calls).toBe(2)
    expect((await outbox.list({ limit: 1 }))[0]).toMatchObject({ status: 'delivered', attempts: 1 })
  })

  it('prunes finished deliveries after keepDays', async () => {
    const { call, advance, outbox } = setup({ keepDays: 1 })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(await outbox.list({ limit: 10 })).toHaveLength(1)
    advance(86_400 + 1)
    expect(await call('webhooks.deliver', {})).toMatchObject({ pruned: 1 })
    expect(await outbox.list({ limit: 10 })).toHaveLength(0)
  })
})

describe('operations', () => {
  it('lists endpoints without urls or secrets', async () => {
    const { call } = setup({
      endpoints: [
        {
          name: 'rebuild',
          url: 'https://api.netlify.com/build_hooks/secret123',
          secret: false,
          publishedOnly: true,
        },
        {
          name: 'search',
          url: 'https://search.example.com/in',
          secret: SECRET,
          types: ['post'],
          include: 'summary',
        },
      ],
    })
    const result = await call('webhooks.endpoints', {})
    expect(result).toEqual({
      endpoints: [
        {
          name: 'rebuild',
          host: 'api.netlify.com',
          events: expect.any(Array),
          publishedOnly: true,
          include: 'full',
          signed: false,
        },
        {
          name: 'search',
          host: 'search.example.com',
          events: expect.any(Array),
          types: ['post'],
          publishedOnly: false,
          include: 'summary',
          signed: true,
        },
      ],
    })
    expect(JSON.stringify(result)).not.toContain('secret123')
  })

  it('needs webhooks.manage', async () => {
    const { call } = setup()
    const anonymous: Actor = { id: 'anonymous', kind: 'system', claims: {} }
    await expect(call('webhooks.deliveries', {}, anonymous)).rejects.toMatchObject({
      code: 'unauthenticated',
    })
    const reader: Actor = { id: 'token:r', kind: 'agent', claims: { scope: 'read' } }
    await expect(call('webhooks.deliver', {}, reader)).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('store outbox', () => {
  it('keeps deliveries as documents only the plugin can see', async () => {
    const store = memoryStore()
    const env = setup({ statuses: [503], outbox: storeOutbox(store) })
    // The setup made its own store; use the one the outbox writes to.
    const host = createHost(
      {
        schema: schemaWithOutbox,
        store,
        plugins: [
          webhooks({
            endpoints: [{ name: 'site', url: 'https://a.example.com/', secret: SECRET }],
            outbox: storeOutbox(store),
            fetch: env.fetch,
            retryTimer: false,
          }),
        ],
      },
      { mode: 'local' },
    )
    const call = (name: string, input: unknown) => host.core.call(name, input, { actor: editor })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    const docs = []
    for await (const doc of store.list(DELIVERY_TYPE, { perspective: 'published' })) docs.push(doc)
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 503, endpoint: 'site' })
    expect(JSON.parse(docs[0]!.body as string)).toMatchObject({ type: 'document.created' })

    expect(await call('documents.get', { id: docs[0]!._id })).toEqual({ document: null })
    const query = await call('documents.query', { query: { from: DELIVERY_TYPE } }).catch((error) => error)
    if (query instanceof Error) expect(query).toBeInstanceOf(VandraError)
    else expect(JSON.stringify(query)).not.toContain('whd-')

    const { deliveries } = (await call('webhooks.deliveries', {})) as { deliveries: unknown[] }
    expect(deliveries).toHaveLength(1)
  })

  it('uses the config store when given none', async () => {
    const store = memoryStore()
    const host = createHost(
      {
        schema: schemaWithOutbox,
        store,
        plugins: [
          webhooks({
            endpoints: [{ name: 'site', url: 'https://a.example.com/', secret: SECRET }],
            outbox: storeOutbox(),
            fetch: receiver([503]).fetch,
            retryTimer: false,
          }),
        ],
      },
      { mode: 'local' },
    )
    await host.core.call(
      'documents.create',
      { type: 'post', id: 'hello', document: { title: 'Hello' } },
      { actor: editor },
    )
    const docs = []
    for await (const doc of store.list(DELIVERY_TYPE, { perspective: 'published' })) docs.push(doc)
    expect(docs).toHaveLength(1)
    await expect(storeOutbox().list({ limit: 1 })).rejects.toThrow('has no store yet')
  })

  it('hands background sending to waitUntil', async () => {
    const env = setup({ delivery: 'background' })
    const kept: Promise<unknown>[] = []
    await env.host.core.call(
      'documents.create',
      { type: 'post', id: 'hello', document: { title: 'Hello' } },
      { actor: editor, waitUntil: (promise) => kept.push(promise) },
    )
    expect(kept).toHaveLength(1)
    await Promise.all(kept)
    expect(env.received).toHaveLength(1)
  })

  it('lets only one process claim a delivery', async () => {
    const store = memoryStore()
    const outbox = storeOutbox(store)
    const delivery = {
      id: 'whd-a',
      endpoint: 'site',
      event: 'document.created',
      documentId: 'hello',
      documentType: 'post',
      body: '{}',
      status: 'pending' as const,
      attempts: 0,
      createdAt: '2026-12-15T10:00:00.000Z',
    }
    await outbox.add([delivery])
    const [first, second] = await Promise.all([
      outbox.claim('2026-12-15T10:00:01.000Z', '2026-12-15T10:01:00.000Z', 10),
      outbox.claim('2026-12-15T10:00:01.000Z', '2026-12-15T10:01:00.000Z', 10),
    ])
    expect(first!.length + second!.length).toBe(1)
    expect(await outbox.claim('2026-12-15T10:00:30.000Z', '2026-12-15T10:02:00.000Z', 10)).toEqual([])
    expect(await outbox.claim('2026-12-15T10:01:00.000Z', '2026-12-15T10:02:00.000Z', 10)).toHaveLength(1)
  })
})

describe('over HTTP', () => {
  it('fires on a publish through the server and runs webhooks.deliver as an operation', async () => {
    const { host, received } = setup()
    const handler = createHandler(host)
    const run = (name: string, input: unknown) =>
      handler(
        new Request(`http://localhost/v1/op/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost' },
          body: JSON.stringify(input),
        }),
      )
    const created = await run('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    expect(created.status).toBe(200)
    expect(received).toHaveLength(1)
    const deliver = await run('webhooks.deliver', {})
    expect(deliver.status).toBe(200)
  })
})
