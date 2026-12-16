/** What the M3 plugin API freeze added: see `src/plugins/README.md`, decisions 32 to 39. */
import { describe, expect, it, vi } from 'vitest'
import {
  builtinOperations,
  CORE_OPERATIONS,
  createHost,
  definePlugin,
  type HookCall,
  isPreviewActor,
  operationsIn,
  pluginActor,
} from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { editor, failure } from '../operations/helpers.js'
import { testStore } from '../operations/store.js'

const echo = definePlugin({
  name: 'echo',
  routes: {
    '/plugins/echo': async (request, context) =>
      Response.json({ method: request.method, waits: context.waitUntil !== undefined }),
  },
})

const host = (plugins = [echo], origins: string[] = [], mode: 'local' | 'hosted' = 'hosted') =>
  createHost(
    { schema, store: testStore(), plugins, origins, ...(mode === 'hosted' ? { auth: 'none' as const } : {}) },
    { mode },
  )

const request = (method: string, headers: Record<string, string> = {}) =>
  new Request('http://cms.test/plugins/echo', { method, headers: { host: 'cms.test', ...headers } })

describe('the origin rule on plugin routes', () => {
  it('lets reads, requests without a cookie and bearer requests through', async () => {
    const h = host()
    for (const req of [
      request('GET', { cookie: 'vandra=1', origin: 'https://evil.test' }),
      request('POST'),
      request('POST', { origin: 'https://evil.test' }),
      request('POST', { cookie: 'vandra=1', authorization: 'Bearer x' }),
      request('POST', { cookie: 'vandra=1', origin: 'http://cms.test' }),
    ])
      expect((await h.route(req))?.status).toBe(200)
  })

  it('refuses a cookie write from another origin, or with no origin', async () => {
    const h = host()
    const other = await failure(h.route(request('POST', { cookie: 'vandra=1', origin: 'https://evil.test' })))
    expect(other.code).toBe('forbidden')
    const none = await failure(h.route(request('DELETE', { cookie: 'vandra=1' })))
    expect(none.code).toBe('forbidden')
  })

  it('on a local server, refuses a write from another origin even without a cookie', async () => {
    const h = host([echo], ['https://site.test'], 'local')
    const other = await failure(h.route(request('POST', { origin: 'https://evil.test' })))
    expect(other.code).toBe('forbidden')
    const bearer = await failure(
      h.route(request('POST', { origin: 'https://evil.test', authorization: 'Bearer x' })),
    )
    expect(bearer.code).toBe('forbidden')
    for (const req of [
      request('POST'),
      request('POST', { origin: 'http://cms.test' }),
      request('POST', { origin: 'https://site.test' }),
      request('GET', { origin: 'https://evil.test' }),
    ])
      expect((await h.route(req))?.status).toBe(200)
  })

  it('accepts an origin listed in the config', async () => {
    const h = host([echo], ['https://site.test'])
    const ok = await h.route(request('POST', { cookie: 'vandra=1', origin: 'https://site.test' }))
    expect(ok?.status).toBe(200)
  })

  it('hands the route the waitUntil it is given', async () => {
    const h = host()
    expect(await (await h.route(request('GET')))!.json()).toEqual({ method: 'GET', waits: false })
    const answer = await h.route(request('GET'), undefined, { waitUntil: () => {} })
    expect(await answer!.json()).toEqual({ method: 'GET', waits: true })
  })
})

describe('hooks', () => {
  it('get the core instance and waitUntil', async () => {
    const seen: HookCall[] = []
    const kept: Promise<unknown>[] = []
    const plugin = definePlugin({
      name: 'watch',
      hooks: {
        operations: ['documents.create'],
        committed(_event, call) {
          seen.push(call)
          call.waitUntil(
            call.core.call(
              'documents.get',
              { id: 'ada', perspective: 'draft' },
              { actor: pluginActor('watch') },
            ),
          )
        },
      },
    })
    const h = host([plugin])
    await h.core.call(
      'documents.create',
      { type: 'person', id: 'ada', document: { name: 'Ada' } },
      { actor: editor, waitUntil: (promise) => kept.push(promise) },
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]!.core).toBe(h.core)
    expect(kept).toHaveLength(1)
    await kept[0]
  })

  it('send a rejected waitUntil promise to onHookError', async () => {
    const onHookError = vi.fn()
    const plugin = definePlugin({
      name: 'fail',
      hooks: { after: (call) => call.waitUntil(Promise.reject(new Error('later'))) },
    })
    const h = createHost({ schema, store: testStore(), plugins: [plugin] }, { mode: 'local', onHookError })
    await h.core.call('schema.get', {}, { actor: editor })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onHookError).toHaveBeenCalledWith(expect.objectContaining({ message: 'later' }), expect.anything())
  })
})

describe('setup', () => {
  it('runs once with every operation registered', () => {
    const setup = vi.fn()
    host([definePlugin({ name: 'checker', setup })])
    expect(setup).toHaveBeenCalledTimes(1)
    const { core, plugins } = setup.mock.calls[0]![0]
    expect(core.operations.get('documents.create')).toBeDefined()
    expect(plugins.map((p: { name: string }) => p.name)).toEqual(['checker'])
  })

  it('refuses to start when it throws or returns a promise', () => {
    expect(() =>
      host([
        definePlugin({
          name: 'strict',
          setup: () => {
            throw new Error('nope')
          },
        }),
      ]),
    ).toThrow('nope')
    expect(() => host([definePlugin({ name: 'lazy', setup: (async () => {}) as never })])).toThrow(
      /returned a promise from setup/,
    )
  })
})

describe('roles in system.permissions', () => {
  it('come from the access policies when one names them, else from the claims', async () => {
    const claimed = { ...editor, claims: { roles: ['editor'] } }
    const plain = host([])
    const fromClaims = await plain.core.call('system.permissions', {}, { actor: claimed })
    expect(fromClaims.actor.roles).toEqual(['editor'])

    const assigning = definePlugin({
      name: 'assign',
      access: { permits: () => true, roles: (actor) => (actor.id === editor.id ? ['admin'] : []) },
    })
    const assigned = await host([assigning]).core.call('system.permissions', {}, { actor: claimed })
    expect(assigned.actor.roles).toEqual(['admin'])
  })
})

describe('the operation list', () => {
  it('names every built-in operation once', () => {
    expect([...CORE_OPERATIONS].sort()).toEqual(builtinOperations.map((operation) => operation.name).sort())
    expect(operationsIn('actors')).toEqual(['resolve'])
  })

  it('tells a preview actor apart', () => {
    expect(isPreviewActor({ id: 'preview:a', kind: 'system', claims: { preview: 'a' } })).toBe(true)
    expect(isPreviewActor(editor)).toBe(false)
  })
})
