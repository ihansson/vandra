/**
 * Live updates: the change feed as the Studio hears it, and the "also
 * editing" presence a document session learns from other people's writes.
 */
import { type Actor, LOCAL_ACTOR } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDemo, schema } from '../app/demo.js'
import { ChangeFeed } from '../src/events.js'
import {
  createApi,
  createCoreAdapter,
  createHttpAdapter,
  DocumentSession,
  type StudioChange,
} from '../src/index.js'
import { setStep } from '../src/model.js'
import { PRESENCE_MS } from '../src/session.js'

const BEN: Actor = { id: 'test:ben', kind: 'person', name: 'Ben', claims: {} }
const SHOP: Actor = { id: 'system:shop', kind: 'system', name: 'Shop', claims: {} }

/** A stream the test writes server-sent events into. */
function stream() {
  const encoder = new TextEncoder()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

afterEach(() => {
  vi.useRealTimers()
})

describe('the change feed', () => {
  it('reports the ids of each change, and an unknown change after it opens again', async () => {
    const streams: Array<ReturnType<typeof stream>> = []
    const feed = new ChangeFeed({
      url: 'http://localhost/v1/events',
      retryMs: 1,
      async open() {
        const next = stream()
        streams.push(next)
        return next.response
      },
    })
    const heard: StudioChange[] = []
    const stop = feed.watch((change) => heard.push(change))
    await tick()
    streams[0]?.send('retry: 1\nevent: ready\ndata: {"drafts":true}\n\n')
    // A heartbeat, and an event split across two chunks.
    streams[0]?.send(': keep-alive\n\nevent: change\r\ndata: {"ids":["a",')
    streams[0]?.send('"b"]}\r\n\r\n')
    await tick()
    expect(feed.live).toBe(true)
    expect(heard).toEqual([{ ids: ['a', 'b'] }])
    // The stream drops: it opens again, and what happened meanwhile is unknown.
    streams[0]?.close()
    await tick()
    await tick()
    expect(streams).toHaveLength(2)
    streams[1]?.send('event: ready\ndata: {}\n\n')
    await tick()
    expect(heard).toEqual([{ ids: ['a', 'b'] }, {}])
    stop()
    expect(feed.live).toBe(false)
  })

  it('does not ask a server without a feed again', async () => {
    let asked = 0
    const feed = new ChangeFeed({
      url: 'http://localhost/v1/events',
      retryMs: 1,
      async open() {
        asked++
        return new Response('Not found', { status: 404 })
      },
    })
    const stop = feed.watch(() => {})
    await tick()
    await tick()
    expect(asked).toBe(1)
    stop()
  })

  it('carries a write on the server to an HTTP adapter, with the same token', async () => {
    const handler = createHandler({ schema, store: memoryStore() }, { mode: 'local' })
    const sent: string[] = []
    const adapter = createHttpAdapter({
      url: 'http://localhost:4321',
      token: 'a-token',
      fetch: (input, init) => {
        const request = new Request(input, init)
        sent.push(`${new URL(request.url).pathname} ${request.headers.get('Authorization')}`)
        return handler(request)
      },
    })
    const heard: StudioChange[] = []
    const stop = adapter.watch?.((change) => heard.push(change))
    await vi.waitFor(() => expect(sent).toContain('/v1/events Bearer a-token'))
    // The stream is open once the server said it is ready; give it a moment.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const api = createApi(adapter)
    const { document } = await api['documents.create']({ type: 'person', document: { name: 'Lin' } })
    await vi.waitFor(() => expect(heard).toContainEqual({ ids: [document._id] }))
    stop?.()
  })
})

describe('who else is editing', () => {
  async function setup(now?: () => number) {
    const { core } = await createDemo()
    const api = createApi(createCoreAdapter(core))
    const ben = createApi(createCoreAdapter(core, { actor: BEN }))
    const shop = createApi(createCoreAdapter(core, { actor: SHOP }))
    const open = async (id: string) => {
      const session = new DocumentSession({
        api,
        id,
        drafts: true,
        debounceMs: 5,
        self: LOCAL_ACTOR.id,
        ...(now ? { now } : {}),
      })
      await session.load()
      return session
    }
    return { api, ben, shop, open }
  }

  it('names someone else who just changed the document, and not oneself', async () => {
    const { ben, open } = await setup()
    const session = await open('grace')
    session.change(setStep(session.getState().doc as never, ['role'], 'Mine'))
    await session.flush()
    await session.refresh()
    expect(session.getState().editors).toEqual([])
    await ben['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada B.' } }] })
    await session.refresh()
    expect(session.getState().editors.map((editor) => editor.id)).toEqual([BEN.id])
    expect(session.getState().doc?.name).toBe('Ada B.')
    session.dispose()
  })

  it('does not count a system write, such as a webhook, as someone editing', async () => {
    const { shop, open } = await setup()
    const session = await open('grace')
    await shop['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada S.' } }] })
    await session.refresh()
    expect(session.getState().doc?.name).toBe('Ada S.')
    expect(session.getState().editors).toEqual([])
    session.dispose()
  })

  it('learns of them while it has unsaved changes, without taking their change yet', async () => {
    const { ben, open } = await setup()
    const session = await open('grace')
    session.hold('typing')
    await ben['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada C.' } }] })
    await session.refresh()
    expect(session.getState().editors.map((editor) => editor.id)).toEqual([BEN.id])
    expect(session.getState().doc?.name).not.toBe('Ada C.')
    session.dispose()
  })

  it('sees them on opening the document, while their change is recent', async () => {
    const recent = await setup()
    const { ben } = recent
    await ben['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada D.' } }] })
    const session = await recent.open('grace')
    expect(session.getState().editors.map((editor) => editor.id)).toEqual([BEN.id])
    session.dispose()

    const later = await setup(() => Date.now() + PRESENCE_MS + 1000)
    await later.ben['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada E.' } }] })
    const old = await later.open('grace')
    expect(old.getState().editors).toEqual([])
    old.dispose()
  })

  it('lets them go two minutes after their last change', async () => {
    let now = Date.now()
    const { ben, open } = await setup(() => now)
    const session = await open('grace')
    await ben['documents.patch']({ id: 'grace', patch: [{ set: { path: ['name'], value: 'Ada F.' } }] })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await session.refresh()
    expect(session.getState().editors).toHaveLength(1)
    now += PRESENCE_MS
    vi.advanceTimersByTime(PRESENCE_MS + 100)
    expect(session.getState().editors).toEqual([])
    session.dispose()
  })
})
