/** The M3 contracts: plugin routes, committed events, permissions, translations, migrations, Studio hints. */
import { describe, expect, it } from 'vitest'
import {
  type AccessPolicy,
  type Actor,
  type CommittedEvent,
  createHost,
  defineMigration,
  definePlugin,
  defineType,
  f,
  MIGRATION_TYPE,
  migrationRecordId,
  migrationStatus,
  runMigrations,
  VandraError,
} from '../src/index.js'
import { schema } from './fixtures/schema.js'
import { ada, doc, editor, failure, grace, hello, readToken, setup } from './operations/helpers.js'
import { testStore } from './operations/store.js'

const throws = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(VandraError)
    return (error as Error).message
  }
  throw new Error('Expected it to throw.')
}

describe('plugin routes outside /auth/', () => {
  const ok = (body: string) => () => new Response(body)

  it('takes routes under /plugins/<name>/ and refuses others', () => {
    const plugin = definePlugin({ name: 'graphql', routes: { '/plugins/graphql/': ok('gql') } })
    expect(Object.keys(plugin.routes)).toEqual(['/plugins/graphql/'])
    expect(throws(() => definePlugin({ name: 'graphql', routes: { '/graphql': ok('') } }))).toMatch(
      '"/auth/" or "/plugins/graphql/"',
    )
    expect(throws(() => definePlugin({ name: 'graphql', routes: { '/plugins/other/x': ok('') } }))).toMatch(
      'must be a path under',
    )
    expect(
      throws(() => definePlugin({ name: 'graphql', routes: { '/plugins/graphql/a/../b': ok('') } })),
    ).toMatch('dot segments')
    expect(
      throws(() => definePlugin({ name: 'graphql', routes: { '/plugins/graphql/a*': ok('') } })),
    ).toMatch('plain path')
  })

  it('routes exact paths first, then the longest wildcard, and lets a route authenticate', async () => {
    const seen: Array<{ path?: string; rest?: string; actor?: string }> = []
    const plugin = definePlugin({
      name: 'hooks',
      routes: {
        '/plugins/hooks/exact': () => new Response('exact'),
        '/plugins/hooks/*': async (request, context) => {
          const actor = await context.authenticate(request)
          seen.push({ path: context.path, rest: context.rest, actor: actor.id })
          return new Response('any')
        },
        '/plugins/hooks/deep/*': (_request, context) => new Response(`deep:${context.rest}`),
      },
    })
    const host = createHost({ schema, store: testStore(), plugins: [plugin] }, { mode: 'local' })
    const get = async (path: string) => {
      const response = await host.route(new Request(`http://localhost${path}`))
      return response ? response.text() : null
    }
    expect(await get('/plugins/hooks/exact')).toBe('exact')
    expect(await get('/plugins/hooks/deep/a/b')).toBe('deep:/a/b')
    expect(await get('/plugins/hooks/deep')).toBe('deep:')
    expect(await get('/plugins/hooks/other')).toBe('any')
    expect(await get('/plugins/hooks')).toBe('any')
    expect(await get('/plugins/hooksmith')).toBeNull()
    expect(await get('/v1/query')).toBeNull()
    expect(seen).toEqual([
      { path: '/plugins/hooks/other', rest: '/other', actor: 'local' },
      { path: '/plugins/hooks', rest: '', actor: 'local' },
    ])
  })

  it('refuses two plugins defining one route', () => {
    const a = definePlugin({ name: 'a', auth: { authenticate: () => null, routes: { '/auth/x': ok('') } } })
    const b = definePlugin({ name: 'b', routes: { '/auth/x': ok('') } })
    expect(
      throws(() => createHost({ schema, store: testStore(), plugins: [a, b] }, { mode: 'local' })),
    ).toMatch('both define the route "/auth/x"')
  })
})

describe('committed hooks', () => {
  function withHook(options: Parameters<typeof setup>[0] = {}, operations?: string[]) {
    const events: CommittedEvent[] = []
    const env = setup({
      documents: [ada, grace, hello],
      ...options,
      config: {
        hooks: [
          {
            ...(operations ? { operations } : {}),
            committed: async (event) => {
              await Promise.resolve()
              events.push(event)
            },
          },
        ],
        ...options.config,
      },
    })
    return { ...env, events }
  }

  it('reports each change with both copies before and after, before the call resolves', async () => {
    const { ed, events } = withHook()
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 4 } }] })
    expect(events).toHaveLength(1)
    const [event] = events
    expect(event).toMatchObject({
      type: 'document.updated',
      id: 'hello',
      documentType: 'post',
      actor: editor.id,
    })
    expect(event!.before).toEqual({ draft: null, published: hello })
    expect(event!.after.published).toEqual(hello)
    expect(event!.after.draft).toMatchObject({ rating: 4, _baseRev: hello._rev })
    expect(event!.rev).toBe(event!.after.draft!._rev)

    await ed.call('documents.publish', { documents: [{ id: 'hello' }] })
    expect(events[1]).toMatchObject({ type: 'document.published', id: 'hello' })
    expect(events[1]!.before.draft).toMatchObject({ rating: 4 })
    expect(events[1]!.after).toMatchObject({ draft: null, published: { rating: 4 } })
  })

  it('reports a create and a delete', async () => {
    const { ed, events } = withHook()
    await ed.call('documents.create', { type: 'person', id: 'new', document: { name: 'New' } })
    expect(events[0]).toMatchObject({
      type: 'document.created',
      id: 'new',
      before: { draft: null, published: null },
      after: { published: null, draft: { name: 'New' } },
    })
    await ed.call('documents.delete', { id: 'new' })
    expect(events[1]).toMatchObject({ type: 'document.deleted', after: { draft: null, published: null } })
  })

  it('only runs for the operations it names, and survives a hook that throws', async () => {
    const errors: unknown[] = []
    const { ed, events } = withHook(
      {
        config: {
          onHookError: (error) => errors.push(error),
          hooks: [
            { operations: ['documents.publish'], committed: (event) => void events.push(event) },
            {
              committed() {
                throw new Error('down')
              },
            },
          ],
        },
      },
      undefined,
    )
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 1 } }] })
    expect(events).toEqual([])
    expect(errors).toHaveLength(1)
  })

  it('does nothing, and reads nothing extra, when no hook asks', async () => {
    const { ed, store } = setup({ documents: [ada, hello] })
    const before = store.writes
    await ed.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['rating'], value: 1 } }] })
    expect(store.writes).toBe(before + 1)
  })
})

describe('system.permissions', () => {
  it('lists what an editor and a read token may do', async () => {
    const { core } = setup({ documents: [ada, hello] })
    const ed = await core.call(
      'system.permissions',
      { id: 'hello' },
      { actor: { ...editor, claims: { roles: ['editor'], role: 'admin' } } },
    )
    expect(ed.actor).toEqual({ id: editor.id, anonymous: false, roles: ['editor', 'admin'] })
    expect(ed.permissions).toContain('documents.publish')
    expect(ed.document).toMatchObject({
      id: 'hello',
      type: 'post',
      operations: { 'documents.patch': true, 'documents.publish': true, 'documents.createTranslation': true },
    })
    expect(ed.types.find((type) => type.name === 'post')).toEqual({
      name: 'post',
      read: 'all',
      readDrafts: 'all',
    })

    const reader = await core.call('system.permissions', {}, { actor: readToken })
    expect(reader.permissions).toEqual(expect.arrayContaining(['documents.read', 'system.info']))
    expect(reader.permissions).not.toContain('documents.readDrafts')
    expect(reader.types.find((type) => type.name === 'post')).toEqual({
      name: 'post',
      read: 'all',
      readDrafts: 'none',
    })
    // A read token cannot read drafts, so it cannot ask about a document through them.
    expect((await failure(core.call('system.permissions', { id: 'hello' }, { actor: readToken }))).code).toBe(
      'not_found',
    )
  })

  it('answers the write rule per document and reports filters as "some"', async () => {
    const authorsOwnOnly: AccessPolicy = {
      read: (actor, type) =>
        type === 'person' && actor.claims.role === 'author' ? { name: { eq: 'x' } } : true,
      write: (actor, operation) => !(operation === 'documents.publish' && actor.claims.role === 'author'),
    }
    const { core } = setup({ documents: [ada, hello], access: authorsOwnOnly })
    const author: Actor = { id: 'test:author', kind: 'person', claims: { role: 'author' } }
    const answer = await core.call('system.permissions', { id: 'hello' }, { actor: author })
    expect(answer.document!.operations['documents.publish']).toBe(false)
    expect(answer.document!.operations['documents.patch']).toBe(true)
    expect(answer.types.find((type) => type.name === 'person')!.read).toBe('some')
  })

  it('lists every permission with the operations that need it', () => {
    const { core } = setup()
    const list = core.permissions()
    expect(list.find((entry) => entry.permission === 'documents.publish')!.operations).toEqual([
      'documents.publish',
    ])
    const drafts = list.find((entry) => entry.permission === 'documents.readDrafts')!
    expect(drafts.alsoNeededBy).toContain('documents.create')
    expect(list.find((entry) => entry.permission === 'system.info')!.operations).toEqual([
      'system.info',
      'system.permissions',
    ])
  })
})

describe('documents.translations', () => {
  const de = doc('hello-de', 'post', {
    ...hello,
    _id: 'hello-de',
    _locale: 'de',
    _updatedAt: '2026-01-01T00:00:00.000Z',
    title: 'Hallo',
  })
  const fr = doc('hello-fr', 'post', {
    ...hello,
    _id: 'hello-fr',
    _locale: 'fr',
    _updatedAt: '2026-03-01T00:00:00.000Z',
  })

  it('lists each locale, the missing ones, and the stale ones', async () => {
    const { ed } = setup({ documents: [ada, hello, de, fr] })
    const result = await ed.call('documents.translations', { id: 'hello-de', perspective: 'published' })
    expect(result).toEqual({
      id: 'hello-de',
      type: 'post',
      localization: 'document',
      sourceLocale: 'en',
      translationKey: 'hello',
      locales: [
        { locale: 'en', exists: true, id: 'hello', updatedAt: hello._updatedAt },
        { locale: 'de', exists: true, id: 'hello-de', updatedAt: de._updatedAt, stale: true },
        { locale: 'fr', exists: true, id: 'hello-fr', updatedAt: fr._updatedAt, stale: false },
      ],
    })
  })

  it('shows drafts and missing languages in the draft perspective', async () => {
    const { ed } = setup({ documents: [ada, hello] })
    await ed.call('documents.createTranslation', { id: 'hello', locale: 'de' })
    const result = await ed.call('documents.translations', { id: 'hello' })
    expect(result.locales).toEqual([
      expect.objectContaining({ locale: 'en', status: 'published' }),
      expect.objectContaining({ locale: 'de', id: 'hello-de', status: 'draft', stale: false }),
      { locale: 'fr', exists: false },
    ])
  })

  it('lists empty localised fields for field-level localisation', async () => {
    const page = doc('about', 'page', { title: { en: 'About', de: 'Über' }, subtitle: { en: 'Us' } })
    const { ed } = setup({ documents: [page] })
    const result = await ed.call('documents.translations', { id: 'about', perspective: 'published' })
    expect(result.localization).toBe('field')
    expect(result.locales).toEqual([
      { locale: 'en', exists: true, missingFields: [] },
      { locale: 'de', exists: true, missingFields: ['subtitle'] },
      { locale: 'fr', exists: false, missingFields: ['title', 'subtitle'] },
    ])
  })

  it('reports none for a type with no localisation, and not_found for what cannot be read', async () => {
    const { ed, core } = setup({ documents: [ada] })
    expect(await ed.call('documents.translations', { id: 'ada' })).toMatchObject({
      localization: 'none',
      locales: [],
    })
    expect((await failure(core.call('documents.translations', { id: 'ada' }))).code).toBe('unauthenticated')
    expect((await failure(ed.call('documents.translations', { id: 'nope' }))).code).toBe('not_found')
  })
})

describe('migrations', () => {
  const split = defineMigration({
    name: 'split-name',
    types: ['person'],
    up(person) {
      const [first, ...rest] = String(person.name ?? '').split(' ')
      return { ...person, name: `${rest.join(' ')}, ${first}`, employer: undefined }
    },
  })

  it('checks its definition', () => {
    expect(throws(() => defineMigration({ name: 'Bad Name', types: ['person'], up: (d) => d }))).toMatch(
      'lowercase',
    )
    expect(throws(() => defineMigration({ name: 'x', types: [], up: (d) => d }))).toMatch('types')
  })

  it('applies to both copies, records itself, and does not run twice', async () => {
    const draft = { ...ada, _rev: 'rev-ada-draft', name: 'Ada King', _baseRev: ada._rev }
    const store = testStore({ documents: [{ ...ada, employer: { _ref: 'x' } }, grace], drafts: [draft] })
    const report = await runMigrations({ schema, store }, [split], { now: () => '2026-12-20T00:00:00.000Z' })
    expect(report.ok).toBe(true)
    expect(report.migrations[0]).toMatchObject({
      status: 'applied',
      record: { name: 'split-name', appliedBy: 'system:migrate', changed: 3 },
    })
    const copies = store.copies('ada')
    expect(copies.published).toMatchObject({ name: 'Lovelace, Ada', _updatedBy: 'system:migrate' })
    expect(copies.published).not.toHaveProperty('employer')
    expect(copies.draft).toMatchObject({ name: 'King, Ada', _baseRev: copies.published!._rev })
    const [record] = await store.get([migrationRecordId('split-name')])
    expect(record).toMatchObject({ _type: MIGRATION_TYPE, name: 'split-name' })

    const again = await runMigrations({ schema, store }, [split])
    expect(again.migrations[0]!.status).toBe('done')
    expect(store.copies('ada').published!.name).toBe('Lovelace, Ada')
    expect(await migrationStatus({ schema, store }, [split])).toEqual([
      { name: 'split-name', record: expect.objectContaining({ changed: 3 }) },
    ])
  })

  it('writes nothing in a dry run, and later migrations see the earlier ones', async () => {
    const store = testStore({ documents: [ada] })
    const upper = defineMigration({
      name: 'upper',
      types: ['person'],
      up: (person) => ({ ...person, name: String(person.name).toUpperCase() }),
    })
    const report = await runMigrations({ schema, store }, [split, upper], { dryRun: true })
    expect(report.migrations.map((m) => m.status)).toEqual(['would-apply', 'would-apply'])
    expect(report.migrations[1]!.changes[0]!.after.name).toBe('LOVELACE, ADA')
    expect(store.copies('ada').published).toEqual(ada)
    expect((await store.get([migrationRecordId('split-name')]))[0]).toBeNull()
  })

  it('stops before writing when a published copy would not pass, and blocks the rest', async () => {
    const store = testStore({ documents: [ada, grace] })
    const blank = defineMigration({
      name: 'blank',
      types: ['person'],
      up: (person) => (person._id === 'grace' ? { ...person, name: undefined } : { ...person, name: 'A' }),
    })
    const report = await runMigrations({ schema, store }, [blank, split])
    expect(report.ok).toBe(false)
    expect(report.migrations[0]).toMatchObject({
      status: 'failed',
      changes: [],
      problems: [{ id: 'grace', perspective: 'published' }],
    })
    expect(report.migrations[1]!.status).toBe('blocked')
    expect(store.copies('ada').published).toEqual(ada)
  })

  it('refuses a type that is not in the schema', async () => {
    const ghost = defineMigration({ name: 'ghost', types: ['ghost'], up: (d) => d })
    await expect(runMigrations({ schema, store: testStore() }, [ghost])).rejects.toThrow('not in the schema')
  })

  it('keeps migration records out of system.check', async () => {
    const store = testStore({ documents: [ada] })
    await runMigrations({ schema, store }, [split])
    const { core } = setup()
    const host = createHost({ schema, store }, { mode: 'local' })
    expect(core).toBeDefined()
    const report = await host.core.call('system.check', {}, { actor: editor })
    expect(report.errors).toEqual([])
  })
})

describe('studio hints', () => {
  const fields = { title: f.string(), seo: f.object({ title: f.string() }), body: f.string() }

  it('keeps checked hints and turns columns into objects', () => {
    const type = defineType({
      name: 'article',
      fields,
      studio: {
        title: 'title',
        groups: [
          { name: 'content', fields: ['title', 'body'] },
          { name: 'seo', title: 'SEO', fields: ['seo'] },
        ],
        columns: ['title', { field: 'seo.title', width: 20 }, '_updatedAt'],
        orderBy: { field: '_updatedAt', direction: 'desc' },
        orderings: [{ name: 'byTitle', by: [{ field: 'title' }] }],
        custom: { anything: true },
      },
    })
    expect(type.studio!.columns).toEqual([
      { field: 'title' },
      { field: 'seo.title', width: 20 },
      { field: '_updatedAt' },
    ])
    expect(type.studio!.custom).toEqual({ anything: true })
  })

  it('refuses hints that name fields the type does not have', () => {
    const bad = (studio: Record<string, unknown>) =>
      throws(() => defineType({ name: 'article', fields, studio }))
    expect(bad({ title: 'nope' })).toMatch('title names "nope"')
    expect(bad({ groups: [{ name: 'a', fields: ['nope'] }] })).toMatch('"nope"')
    expect(
      bad({
        groups: [
          { name: 'a', fields: ['title'] },
          { name: 'b', fields: ['title'] },
        ],
      }),
    ).toMatch('in both "a" and "b"')
    expect(bad({ columns: ['body.x'] })).toMatch('"body.x"')
    expect(bad({ orderBy: { field: 'nope' } })).toMatch('sorts by "nope"')
    expect(bad({ orderings: [{ name: 'x', by: [] }] })).toMatch('at least one sort key')
  })
})
