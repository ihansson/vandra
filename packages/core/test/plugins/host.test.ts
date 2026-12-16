import { describe, expect, it, vi } from 'vitest'
import {
  type Actor,
  ANONYMOUS_ACTOR,
  type ConfigInput,
  createHost,
  defineConfig,
  defineOperation,
  definePlugin,
  defineSchema,
  defineStudioPlugin,
  defineType,
  f,
  LOCAL_ACTOR,
  type PluginDef,
  pluginActor,
  s,
  VandraError,
} from '../../src/index.js'
import { schema, seoPlugin } from '../fixtures/schema.js'
import { doc, editor, failure } from '../operations/helpers.js'
import { testStore } from '../operations/store.js'

const ada: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }

/** An auth plugin that reads the actor id from a header. */
const headerAuth = (name = 'auth-header', header = 'x-actor', extra: Partial<PluginDef['auth']> = {}) =>
  definePlugin({
    name,
    auth: {
      authenticate(request) {
        const id = request.headers.get(header)
        if (id === 'bad') throw new VandraError('unauthenticated', 'That token is not valid.')
        return id ? { id, kind: 'person', claims: {} } : null
      },
      ...extra,
    },
  })

const config = (input: Partial<ConfigInput> = {}) => ({ schema, store: testStore(), ...input })
const request = (headers: Record<string, string> = {}, path = '/') =>
  new Request(`https://cms.example.com${path}`, { headers })
const message = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    expect(error).toMatchObject({ code: 'invalid_schema' })
    return (error as Error).message
  }
  throw new Error('Expected it to throw.')
}

describe('definePlugin', () => {
  it('returns a frozen plugin with its hooks and access named after it', () => {
    const plugin = definePlugin({
      name: 'audit',
      hooks: { after() {} },
      access: { read: () => true },
    })
    expect(Object.isFrozen(plugin)).toBe(true)
    expect(plugin.hooks).toHaveLength(1)
    expect(plugin.hooks[0]!.name).toBe('audit')
    expect(plugin.access!.name).toBe('audit')
    expect(plugin.operations).toEqual([])
  })

  it('rejects a bad name or prefix', () => {
    expect(message(() => definePlugin({ name: 'Auth GitHub' }))).toContain('not a valid plugin name')
    expect(message(() => definePlugin({ name: 'x', prefix: 'documents' }))).toContain('belongs to core')
    expect(message(() => definePlugin({ name: 'x', prefix: 'my_prefix' }))).toContain('letters and digits')
  })

  it('ties operations to the reserved prefix', () => {
    const audit = defineOperation({
      name: 'seo.audit',
      description: 'Check a page.',
      input: s.object({}),
      output: s.object({}),
      permission: 'seo.audit',
      mutates: false,
      run: async () => ({}),
    })
    expect(message(() => definePlugin({ name: 'seo', operations: [audit] }))).toContain(
      'must reserve a "prefix"',
    )
    expect(message(() => definePlugin({ name: 'seo', prefix: 'search', operations: [audit] }))).toContain(
      'must start with the plugin\'s prefix "search."',
    )
    expect(definePlugin({ name: 'seo', prefix: 'seo', operations: [audit] }).operations).toHaveLength(1)
  })

  it('keeps routes under /auth/ and the login start among them', () => {
    const authenticate = () => null
    const handler = () => new Response('ok')
    expect(
      message(() => definePlugin({ name: 'a', auth: { authenticate, routes: { '/v1/op/x': handler } } })),
    ).toContain('under "/auth/"')
    expect(
      message(() => definePlugin({ name: 'a', auth: { authenticate, routes: { '/auth/../v1': handler } } })),
    ).toContain('plain path')
    expect(
      message(() =>
        definePlugin({
          name: 'a',
          auth: { authenticate, login: { label: 'Sign in', start: '/auth/a/start' } },
        }),
      ),
    ).toContain('not one of its routes')
    expect(
      message(() =>
        definePlugin({
          name: 'a',
          auth: {
            authenticate,
            login: { label: 'Sign in', start: '/auth/a/start', logout: '/auth/a/out' },
            routes: { '/auth/a/start': handler },
          },
        }),
      ),
    ).toContain('not one of its plain routes')
  })
})

describe('defineConfig', () => {
  it('fills in defaults, drops falsy plugins and freezes the result', () => {
    const made = defineConfig(config({ plugins: [false, headerAuth(), null, undefined] }))
    expect(made.plugins.map((plugin) => plugin.name)).toEqual(['auth-header'])
    expect(made.publicRead).toBe(true)
    expect(made.origins).toEqual([])
    expect(made.auth).toBeUndefined()
    expect(Object.isFrozen(made)).toBe(true)
    expect(made.schema).toBe(schema)
  })

  it('says what is wrong with a bad config', () => {
    expect(message(() => defineConfig({ schema } as never))).toContain('"store" must be a document store')
    expect(message(() => defineConfig({ store: testStore() } as never))).toContain('defineSchema')
    expect(message(() => defineConfig(config({ auth: 'open' as never })))).toContain('can only be "none"')
    expect(message(() => defineConfig(config({ plugins: [seoPlugin as never] })))).toContain('definePlugin')
    expect(message(() => defineConfig(config({ origins: ['https://example.com/studio'] })))).toContain(
      'not an origin',
    )
  })
})

describe('starting the host', () => {
  it('refuses a hosted server with no auth plugin unless auth is "none"', () => {
    expect(message(() => createHost(config()))).toContain('needs at least one auth plugin')
    expect(createHost(config({ auth: 'none' })).mode).toBe('hosted')
    expect(createHost(config(), { mode: 'local' }).mode).toBe('local')
    expect(message(() => createHost(config({ auth: 'none', plugins: [headerAuth()] })))).toContain(
      'Remove one',
    )
  })

  it('names the import to add when a schema half is missing', () => {
    const bare = defineSchema({ types: [defineType({ name: 'page', fields: { title: f.string() } })] })
    const seo = definePlugin({
      name: 'seo',
      prefix: 'seo',
      schema: { import: "import { seoFields } from 'vandra-plugin-seo/schema'" },
    })
    const error = message(() =>
      createHost({ schema: bare, store: testStore(), plugins: [seo] }, { mode: 'local' }),
    )
    expect(error).toContain("import { seoFields } from 'vandra-plugin-seo/schema'")
    expect(error).toContain('schema.ts')
    // The fixture schema has the schema half, with the same name and prefix.
    expect(createHost(config({ plugins: [seo] }), { mode: 'local' }).info.plugins).toEqual([
      { name: 'seo', prefix: 'seo' },
    ])
  })

  it('rejects plugins that collide', () => {
    const local = { mode: 'local' } as const
    expect(message(() => createHost(config({ plugins: [headerAuth(), headerAuth()] }), local))).toContain(
      'listed twice',
    )
    expect(
      message(() =>
        createHost(
          config({
            plugins: [definePlugin({ name: 'a', prefix: 'x' }), definePlugin({ name: 'b', prefix: 'x' })],
          }),
          local,
        ),
      ),
    ).toContain('both reserve the prefix "x"')
    // "seo" belongs to the schema plugin of that name.
    expect(
      message(() =>
        createHost(config({ plugins: [definePlugin({ name: 'search', prefix: 'seo' })] }), local),
      ),
    ).toContain('schema plugin "seo" already holds')
    expect(
      message(() =>
        createHost(config({ plugins: [definePlugin({ name: 'seo', prefix: 'search' })] }), local),
      ),
    ).toContain('A plugin reserves one prefix')
    const routes = { '/auth/start': () => new Response('ok') }
    expect(
      message(() =>
        createHost(
          config({ plugins: [headerAuth('a', 'x-a', { routes }), headerAuth('b', 'x-b', { routes })] }),
        ),
      ),
    ).toContain('both define the route "/auth/start"')
  })
})

describe('authentication', () => {
  it('asks auth plugins in order and takes the first actor', async () => {
    const host = createHost(
      config({ plugins: [headerAuth('first', 'x-first'), headerAuth('second', 'x-second')] }),
    )
    expect((await host.authenticate(request({ 'x-second': 'b:2' }))).id).toBe('b:2')
    expect((await host.authenticate(request({ 'x-first': 'a:1', 'x-second': 'b:2' }))).id).toBe('a:1')
  })

  it('falls back to the anonymous actor when hosted and the local actor when local', async () => {
    const hosted = createHost(config({ plugins: [headerAuth()] }))
    expect(await hosted.authenticate(request())).toBe(ANONYMOUS_ACTOR)
    const local = createHost(config({ plugins: [headerAuth()] }), { mode: 'local' })
    expect(await local.authenticate(request())).toBe(LOCAL_ACTOR)
    expect((await local.authenticate(request({ 'x-actor': 'a:1' }))).id).toBe('a:1')
    const named = createHost(config(), {
      mode: 'local',
      localActor: { id: 'local:ian', kind: 'person', name: 'Ian', claims: {} },
    })
    expect((await named.authenticate(request())).name).toBe('Ian')
    expect(message(() => createHost(config(), { mode: 'local', localActor: ada }))).toContain('local actor')
  })

  it('stops the chain when a plugin rejects the credentials', async () => {
    const host = createHost(
      config({ plugins: [headerAuth('first', 'x-first'), headerAuth('second', 'x-second')] }),
    )
    const error = await failure(host.authenticate(request({ 'x-first': 'bad', 'x-second': 'b:2' })))
    expect(error.code).toBe('unauthenticated')
  })

  it('refuses an actor id that core keeps for itself', async () => {
    const host = createHost(config({ plugins: [headerAuth()] }))
    for (const id of ['anonymous', 'system', 'system:webhooks', 'local'])
      expect((await failure(host.authenticate(request({ 'x-actor': id })))).code).toBe('internal')
  })
})

describe('routes and logins', () => {
  const github = definePlugin({
    name: 'auth-github',
    auth: {
      login: { label: 'Sign in with GitHub', start: '/auth/github/start' },
      routes: {
        '/auth/github/start': (_request, context) =>
          new Response(`${context.path} ${context.mode} ${context.core.store.name}`),
      },
      authenticate: () => null,
    },
  })

  it('answers a plugin route and nothing else', async () => {
    const host = createHost(config({ plugins: [github] }))
    const response = await host.route(request({}, '/auth/github/start'))
    expect(await response!.text()).toBe('/auth/github/start hosted test')
    expect(await host.route(request({}, '/auth/github/other'))).toBeNull()
    // A server mounted under a base path passes the path it has left.
    expect(await host.route(request({}, '/api/cms/auth/github/start'))).toBeNull()
    expect(await host.route(request({}, '/api/cms/auth/github/start'), '/auth/github/start')).not.toBeNull()
  })

  it('lists logins through system.info for a caller who has not signed in', async () => {
    const host = createHost(config({ plugins: [github], publicRead: false }))
    expect(await host.core.call('system.info', {})).toEqual({
      mode: 'hosted',
      publicRead: false,
      logins: [{ plugin: 'auth-github', label: 'Sign in with GitHub', start: '/auth/github/start' }],
      actor: { id: 'anonymous', kind: 'person', anonymous: true },
    })
    // The plugin list is for signed-in callers only.
    expect(await host.core.call('system.info', {}, { actor: ada })).toMatchObject({
      plugins: [{ name: 'auth-github' }],
      actor: { id: 'github:1', name: 'Ada', anonymous: false },
    })
    // Even under an access plugin that grants nothing.
    const locked = createHost(
      config({ plugins: [github, definePlugin({ name: 'locked', access: { permits: () => false } })] }),
    )
    expect(await locked.core.call('system.info', {})).toMatchObject({ mode: 'hosted' })
    expect(locked.core.operationsFor(ANONYMOUS_ACTOR).map((operation) => operation.name)).toEqual([
      'system.info',
      'system.permissions',
    ])
  })
})

describe('what plugins add to core', () => {
  const published = [doc('p1', 'person', { name: 'Ada' })]

  it('registers plugin operations and runs them through the pipeline', async () => {
    const count = defineOperation({
      name: 'stats.count',
      description: 'Count the documents of a type.',
      input: s.object({ type: s.string() }),
      output: s.object({ count: s.number() }),
      permission: 'stats.count',
      mutates: false,
      async run(ctx, input) {
        const result = await ctx.engine.execute(
          { from: input.type, select: { _id: true }, count: true } as never,
          { read: ctx.access.read },
        )
        return { count: result.count ?? result.items.length }
      },
    })
    const host = createHost(
      config({
        store: testStore({ documents: published }),
        plugins: [headerAuth(), definePlugin({ name: 'stats', prefix: 'stats', operations: [count] })],
      }),
    )
    expect(host.core.operations.has('stats.count')).toBe(true)
    expect(await host.core.call('stats.count', { type: 'person' }, { actor: ada })).toEqual({ count: 1 })
    expect((await failure(host.core.call('stats.count', { type: 'person' }))).code).toBe('unauthenticated')
  })

  it('runs hooks in config order', async () => {
    const calls: string[] = []
    const hook = (name: string) =>
      definePlugin({
        name,
        hooks: {
          operations: ['documents.get'],
          before: () => void calls.push(`before ${name}`),
          after: () => void calls.push(`after ${name}`),
        },
      })
    const host = createHost(
      config({ store: testStore({ documents: published }), plugins: [hook('one'), hook('two')] }),
      { mode: 'local' },
    )
    await host.core.call('documents.get', { id: 'p1' }, { actor: editor })
    await host.core.call('schema.get', {}, { actor: editor })
    expect(calls).toEqual(['before one', 'before two', 'after one', 'after two'])
  })

  it('combines access plugins by intersection', async () => {
    const noPeople = definePlugin({
      name: 'no-people',
      access: { read: (_actor, type) => type !== 'person' },
    })
    const host = createHost(
      config({ store: testStore({ documents: published }), plugins: [headerAuth(), noPeople] }),
    )
    expect(await host.core.call('documents.get', { id: 'p1' }, { actor: ada })).toMatchObject({
      document: null,
    })
    const open = createHost(config({ store: testStore({ documents: published }), plugins: [headerAuth()] }))
    expect(await open.core.call('documents.get', { id: 'p1' }, { actor: ada })).toMatchObject({
      document: { _id: 'p1' },
    })
  })

  it('lets a preview link on a private site read its own draft and nothing else', async () => {
    const preview = { secret: 'a'.repeat(32), urls: { person: () => '/person' } }
    const drafts = [{ ...published[0]!, name: 'Draft name' }]
    const make = (publicRead: boolean) =>
      createHost(
        config({
          store: testStore({ documents: [...published, { ...published[0]!, _id: 'p2' }], drafts }),
          plugins: [headerAuth()],
          publicRead,
          preview,
        }),
      )
    for (const publicRead of [false, true]) {
      const host = make(publicRead)
      const link = await host.core.call('documents.preview', { id: 'p1' }, { actor: ada })
      const actor = await host.core.previewActor(link.token!)
      const type = published[0]!._type
      const seen = await host.core.call(
        'documents.query',
        { from: type, perspective: 'draft', select: { _id: true, name: true } },
        { actor },
      )
      // Its own draft, and the other document only where anyone may read it.
      const items = seen.items as Array<{ _id: string; name: string }>
      expect(items.map((item) => item._id).sort()).toEqual(publicRead ? ['p1', 'p2'] : ['p1'])
      expect(items.find((item) => item._id === 'p1')).toMatchObject({ name: 'Draft name' })
      const other = await host.core.call('documents.get', { id: 'p2' }, { actor })
      expect(other.document === null).toBe(!publicRead)
      // The schema and the list of plugins are for people who have signed in.
      expect((await failure(host.core.call('schema.get', {}, { actor }))).code).toBe('forbidden')
      expect((await host.core.call('system.info', {}, { actor })).plugins).toBeUndefined()
    }
  })

  it('closes published content to anonymous readers when publicRead is false', async () => {
    const store = () => testStore({ documents: published })
    const open = createHost(config({ store: store(), plugins: [headerAuth()] }))
    expect(await open.core.call('documents.get', { id: 'p1' })).toMatchObject({ document: { _id: 'p1' } })

    const closed = createHost(config({ store: store(), plugins: [headerAuth()], publicRead: false }))
    expect((await failure(closed.core.call('documents.get', { id: 'p1' }))).code).toBe('unauthenticated')
    expect(await closed.core.call('documents.get', { id: 'p1' }, { actor: ada })).toMatchObject({
      document: { _id: 'p1' },
    })
    // A plugin's own actor still works, and so does a read token within its scope.
    await closed.core.call('documents.get', { id: 'p1' }, { actor: pluginActor('webhooks') })
    const token: Actor = { id: 'token:1', kind: 'agent', claims: { scope: 'read' } }
    await closed.core.call('documents.get', { id: 'p1' }, { actor: token })
    expect(
      (await failure(closed.core.call('documents.publish', { documents: [{ id: 'p1' }] }, { actor: token })))
        .code,
    ).toBe('forbidden')

    // With an access plugin that only filters reads, the default policy still grants.
    const filtered = createHost(
      config({
        store: store(),
        publicRead: false,
        plugins: [headerAuth(), definePlugin({ name: 'filter', access: { read: () => true } })],
      }),
    )
    expect((await failure(filtered.core.call('documents.get', { id: 'p1' }))).code).toBe('unauthenticated')
    expect(
      (
        await failure(
          filtered.core.call('documents.publish', { documents: [{ id: 'p1' }] }, { actor: token }),
        )
      ).code,
    ).toBe('forbidden')
  })
})

describe('actor names', () => {
  it('asks each auth plugin for the ids still unknown and survives one that fails', async () => {
    const asked: string[][] = []
    const onPluginError = vi.fn()
    const host = createHost(
      config({
        plugins: [
          headerAuth('broken', 'x-a', {
            resolveActors() {
              throw new Error('provider down')
            },
          }),
          headerAuth('github', 'x-b', {
            resolveActors(ids) {
              asked.push(ids)
              return ids
                .filter((id) => id.startsWith('github:'))
                .map((id) => ({ id, name: `User ${id.slice(7)}` }))
            },
          }),
          headerAuth('other', 'x-c', {
            resolveActors(ids) {
              asked.push(ids)
              return [
                { id: 'github:1', name: 'Wrong' },
                { id: 'never-asked', name: 'Nope' },
              ]
            },
          }),
        ],
      }),
      { onPluginError },
    )
    expect(await host.resolveActors(['github:1', 'system:webhooks', 'oidc:9', 'github:1'])).toEqual([
      { id: 'github:1', name: 'User 1' },
      { id: 'system:webhooks', name: 'webhooks' },
    ])
    expect(asked).toEqual([['github:1', 'oidc:9'], ['oidc:9']])
    expect(onPluginError).toHaveBeenCalledWith(expect.any(Error), {
      plugin: 'broken',
      phase: 'resolveActors',
    })
  })

  it('knows the local actor', async () => {
    const host = createHost(config(), { mode: 'local' })
    expect(await host.resolveActors(['local'])).toEqual([{ id: 'local', name: 'Local user' }])
  })
})

describe('defineStudioPlugin', () => {
  it('keeps UI strings keyed by locale, each name under the plugin', () => {
    const plugin = defineStudioPlugin({
      name: 'seo',
      strings: {
        en: { 'seo.score': 'Score {score}', 'seo.issues': { one: '1 issue', other: '{count} issues' } },
        'pt-br': {},
      },
    })
    expect(plugin.strings.en?.['seo.score']).toBe('Score {score}')
    expect(Object.keys(plugin.strings)).toEqual(['en', 'pt-BR'])
    expect(defineStudioPlugin({ name: 'seo' }).strings).toEqual({})
    expect(message(() => defineStudioPlugin({ name: 'seo', strings: { en: { score: 'x' } } }))).toContain(
      'must start with the plugin\'s name, as "seo.score"',
    )
    expect(
      message(() => defineStudioPlugin({ name: 'seo', strings: { sv: { 'seo.score': 'x' } } })),
    ).toContain('needs English (en)')
    expect(
      message(() => defineStudioPlugin({ name: 'seo', strings: { en: { 'seo.x': { one: 'a' } as never } } })),
    ).toContain('plural forms')
    expect(message(() => defineStudioPlugin({ name: 'seo', strings: { 'no!': {} } }))).toContain(
      'is not a locale',
    )
  })

  it('keys inputs by plugin field type name', () => {
    const Input = () => null
    const plugin = defineStudioPlugin({ name: 'seo', inputs: { 'seo.group': Input } })
    expect(plugin.inputs['seo.group']).toBe(Input)
    expect(plugin.views).toEqual({})
    expect(message(() => defineStudioPlugin({ name: 'seo', inputs: { string: Input } }))).toContain(
      'plugin field type name',
    )
  })

  it('gives views and tools a title, and keeps components', () => {
    const View = () => null
    const Slot = () => null
    const plugin = defineStudioPlugin({
      name: 'seo',
      views: { 'word-count': View, score: { title: 'SEO score', component: View, types: ['post'] } },
      tools: { audit: { component: View, icon: View } },
      components: { DocumentListItem: Slot },
    })
    expect(plugin.views['word-count']).toEqual({ title: 'Word count', component: View })
    expect(plugin.views.score).toEqual({ title: 'SEO score', component: View, types: ['post'] })
    expect(plugin.tools.audit).toEqual({ title: 'Audit', component: View, icon: View })
    expect(plugin.components.DocumentListItem).toBe(Slot)
  })

  it('refuses a view or tool it cannot draw or address', () => {
    const View = () => null
    expect(message(() => defineStudioPlugin({ name: 'seo', views: { 'Word Count': View } }))).toContain(
      'lowercase words joined by hyphens',
    )
    expect(
      message(() => defineStudioPlugin({ name: 'seo', tools: { audit: { title: 'Audit' } as never } })),
    ).toContain('must be a component')
    expect(message(() => defineStudioPlugin({ name: 'seo', components: { Rail: 'nope' } }))).toContain(
      'components.Rail must be a component',
    )
  })

  it('gives palette commands a title and a scope, and checks them', () => {
    const run = () => {}
    const plugin = defineStudioPlugin({
      name: 'seo',
      commands: {
        'copy-link': { run },
        audit: { title: 'Run an audit', run, scope: 'document', types: ['post'], keywords: ['check'] },
        tokens: { run, permission: 'authToken.manage' },
      },
    })
    expect(plugin.commands['copy-link']).toEqual({ title: 'Copy link', run, scope: 'global' })
    expect(plugin.commands.audit).toEqual({
      title: 'Run an audit',
      run,
      scope: 'document',
      types: ['post'],
      keywords: ['check'],
    })
    expect(plugin.commands.tokens?.permission).toBe('authToken.manage')
    expect(defineStudioPlugin({ name: 'seo' }).commands).toEqual({})
    expect(message(() => defineStudioPlugin({ name: 'seo', commands: { 'Copy Link': { run } } }))).toContain(
      'lowercase words joined by hyphens',
    )
    expect(message(() => defineStudioPlugin({ name: 'seo', commands: { audit: {} as never } }))).toContain(
      'with a run function',
    )
    expect(
      message(() =>
        defineStudioPlugin({ name: 'seo', commands: { audit: { run, scope: 'page' as never } } }),
      ),
    ).toContain('use "global" or "document"')
    expect(
      message(() => defineStudioPlugin({ name: 'seo', commands: { audit: { run, types: ['post'] } } })),
    ).toContain('only a command with scope "document" has')
  })
})

describe('what M2 added to the host', () => {
  const secret = 'p'.repeat(32)
  const preview = { secret, urls: { person: () => '/team' } }
  const hosted = (input: Partial<ConfigInput> = {}) =>
    createHost(config({ plugins: [headerAuth()], preview, ...input }), { mode: 'hosted' })

  it('answers actors.resolve from the auth plugins', async () => {
    const host = createHost(
      config({
        plugins: [
          headerAuth('auth-header', 'x-actor', {
            resolveActors: (ids) => ids.map((id) => ({ id, name: `Name of ${id}` })),
          }),
        ],
      }),
      { mode: 'local' },
    )
    expect(await host.core.call('actors.resolve', { ids: ['github:1', 'local'] }, { actor: ada })).toEqual({
      actors: [
        { id: 'github:1', name: 'Name of github:1' },
        { id: 'local', name: 'Local user' },
      ],
    })
  })

  it('turns a preview token into the preview actor before any auth plugin is asked', async () => {
    const store = testStore({ documents: [doc('ada', 'person', { name: 'Ada' })] })
    const host = hosted({ store })
    const { token } = await host.core.call('documents.preview', { id: 'ada' }, { actor: ada })
    const bearer = new Request('https://cms.example/v1/query', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(await host.authenticate(bearer)).toMatchObject({ id: 'preview:ada', claims: { preview: 'ada' } })
    const image = new Request(`https://cms.example/v1/assets/img?vandra-preview=${token}`)
    expect((await host.authenticate(image)).id).toBe('preview:ada')
    // Only a read carries it in the address.
    const post = new Request(`https://cms.example/v1/op/x?vandra-preview=${token}`, { method: 'POST' })
    expect(await host.authenticate(post)).toBe(ANONYMOUS_ACTOR)
    const bad = new Request('https://cms.example/', { headers: { authorization: 'Bearer vpt_nope.nope' } })
    expect((await failure(host.authenticate(bad))).code).toBe('unauthenticated')
    // Any other bearer token is the plugins' business.
    const other = new Request('https://cms.example/', {
      headers: { authorization: 'Bearer abc', 'x-actor': 'github:7' },
    })
    expect((await host.authenticate(other)).id).toBe('github:7')
  })

  it('refuses a plugin that hands out a preview actor', async () => {
    const host = createHost(config({ plugins: [headerAuth()] }), { mode: 'hosted' })
    const request = new Request('https://cms.example/', { headers: { 'x-actor': 'preview:ada' } })
    expect((await failure(host.authenticate(request))).message).toContain('core keeps for itself')
  })

  it('needs a preview secret when hosted, and checks the preview settings', () => {
    expect(() => hosted({ preview: { urls: preview.urls } })).toThrow(/preview\.secret/)
    expect(() => createHost(config({ preview: { urls: preview.urls } }), { mode: 'local' })).not.toThrow()
    expect(() => defineConfig(config({ preview: { secret, urls: { nothing: () => '/' } } }))).toThrow(
      /not a type/,
    )
    expect(() => defineConfig(config({ preview: { secret: 'short', urls: {} } }))).toThrow(/32 characters/)
    expect(() =>
      defineConfig(config({ preview: { secret, urls: {}, origin: 'https://a.example/x' } })),
    ).toThrow(/origin/)
  })
})
