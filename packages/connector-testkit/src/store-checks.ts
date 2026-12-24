import {
  type AggregateRow,
  createQueryEngine,
  type DocumentStore,
  isDatetime,
  type Mutation,
  type MutationResult,
  type PatchStep,
  type Query,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
  Unsupported,
  type WriteResult,
} from '@vandracms/core'
import { check, equal, fail, rejects } from './assert.js'
import {
  collect,
  content,
  delay,
  eventually,
  ids,
  KIT_SCHEMA,
  makeDoc,
  richDoc,
  sortedIds,
} from './fixtures.js'

export interface CheckEnv {
  /** How long to wait for asynchronous effects such as `watch` notifications. */
  timeoutMs: number
}

export interface StoreCheck {
  id: string
  group: string
  title: string
  /** When the check applies. Checks without it apply to every store. */
  applies?: (capabilities: StoreCapabilities) => boolean
  run(store: DocumentStore, env: CheckEnv): Promise<void>
}

export const CAPABILITY_NAMES = [
  'query',
  'transactions',
  'drafts',
  'history',
  'search',
  'watch',
  'version',
  'concurrentWriters',
  'aggregate',
] as const satisfies ReadonlyArray<keyof StoreCapabilities>

/** Capabilities added after the first store interface, which a store may leave out to mean false. */
export const OPTIONAL_CAPABILITIES: ReadonlySet<keyof StoreCapabilities> = new Set(['aggregate'])

/** The optional method that each method-backed capability gates. */
export const CAPABILITY_METHODS = {
  query: 'query',
  history: 'history',
  search: 'search',
  watch: 'watch',
  version: 'version',
} as const satisfies Partial<Record<keyof StoreCapabilities, keyof DocumentStore>>

function okResult(result: MutationResult | undefined, what: string): Extract<MutationResult, { ok: true }> {
  check(result, `${what}: the write returned no result for this mutation.`)
  if (!result.ok) fail(`${what}: expected success, got ${result.code}: ${result.message}`)
  return result
}

function failedResult(
  result: MutationResult | undefined,
  code: string,
  what: string,
): Extract<MutationResult, { ok: false }> {
  check(result, `${what}: the write returned no result for this mutation.`)
  check(!result.ok, `${what}: expected the mutation to fail with "${code}", but it succeeded.`)
  equal(result.code, code, `${what}: wrong error code.`)
  check(
    typeof result.message === 'string' && result.message.length > 0,
    `${what}: the failure has no message.`,
  )
  return result
}

async function create(
  store: DocumentStore,
  doc: StoredDocument,
  perspective: 'published' | 'draft' = 'published',
) {
  const result = await store.write([{ op: 'create', doc, perspective }])
  check(result.ok, `Setup: creating "${doc._id}" (${perspective}) failed: ${JSON.stringify(result.results)}`)
  return okResult(result.results[0], 'Setup').rev!
}

async function getOne(store: DocumentStore, id: string, perspective: 'published' | 'draft' = 'published') {
  const [doc] = await store.get([id], { perspective })
  return doc ?? null
}

// ---------------------------------------------------------------------------
// Required behaviour
// ---------------------------------------------------------------------------

const basics: StoreCheck[] = [
  {
    id: 'identity',
    group: 'interface',
    title: 'has a name, the current interface version and a complete capability set',
    async run(store) {
      check(typeof store.name === 'string' && store.name.length > 0, '`name` must be a non-empty string.')
      equal(store.apiVersion, STORE_API_VERSION, '`apiVersion` must be the current store interface version.')
      check(
        typeof store.capabilities === 'object' && store.capabilities !== null,
        '`capabilities` must be an object.',
      )
      for (const name of CAPABILITY_NAMES)
        check(
          typeof store.capabilities[name] === 'boolean' ||
            (OPTIONAL_CAPABILITIES.has(name) && store.capabilities[name] === undefined),
          `Capability "${name}" must be declared as a boolean.`,
        )
      const unknown = Object.keys(store.capabilities).filter(
        (key) => !(CAPABILITY_NAMES as readonly string[]).includes(key),
      )
      check(unknown.length === 0, `Unknown capabilities declared: ${unknown.join(', ')}.`)
      for (const method of ['get', 'list', 'write'] as const)
        check(typeof store[method] === 'function', `Required method \`${method}\` is missing.`)
    },
  },
  {
    id: 'capabilities-honest',
    group: 'interface',
    title: 'has the optional methods it declares, and only those',
    async run(store) {
      for (const [capability, method] of Object.entries(CAPABILITY_METHODS)) {
        const declared = store.capabilities[capability as keyof StoreCapabilities]
        const present = typeof store[method] === 'function'
        if (declared && !present) fail(`Capability "${capability}" is declared but \`${method}\` is missing.`)
        if (!declared && store[method] !== undefined)
          fail(
            `\`${method}\` is present but capability "${capability}" is not declared. Leave the method out.`,
          )
      }
      if (store.close !== undefined) check(typeof store.close === 'function', '`close` must be a function.')
    },
  },
  {
    id: 'starts-empty',
    group: 'reads',
    title: 'starts empty (the factory must return a fresh store)',
    async run(store) {
      equal(await collect(store.list(null)), [], 'A new store must hold no documents.')
      equal(await store.get([]), [], '`get([])` must return an empty array.')
    },
  },
  {
    id: 'get-order',
    group: 'reads',
    title: '`get` returns documents in the order asked, with null for each missing id',
    async run(store) {
      await store.write([
        { op: 'create', doc: makeDoc('a'), perspective: 'published' },
        { op: 'create', doc: makeDoc('b'), perspective: 'published' },
        { op: 'create', doc: makeDoc('c', 'page'), perspective: 'published' },
      ])
      equal(
        ids(await store.get(['c', 'missing', 'a', 'b'])),
        ['c', null, 'a', 'b'],
        'Wrong documents or order.',
      )
      equal(ids(await store.get(['b', 'b'])), ['b', 'b'], 'A repeated id must be returned once per request.')
      equal(ids(await store.get(['missing'])), [null], 'A missing id must give null.')
    },
  },
  {
    id: 'list-by-type',
    group: 'reads',
    title: '`list` returns every document of a type, or of all types for null',
    async run(store) {
      await store.write([
        { op: 'create', doc: makeDoc('p1', 'post'), perspective: 'published' },
        { op: 'create', doc: makeDoc('p2', 'post'), perspective: 'published' },
        { op: 'create', doc: makeDoc('g1', 'page'), perspective: 'published' },
        { op: 'create', doc: makeDoc('asset-1', 'vandra.asset'), perspective: 'published' },
        { op: 'create', doc: makeDoc('s1', 'acme.seo.settings'), perspective: 'published' },
      ])
      equal(sortedIds(await collect(store.list('post'))), ['p1', 'p2'], '`list("post")` is wrong.')
      equal(
        sortedIds(await collect(store.list('vandra.asset'))),
        ['asset-1'],
        'Type names with dots must be listed.',
      )
      equal(
        sortedIds(await collect(store.list('acme.seo.settings'))),
        ['s1'],
        'Plugin type names must be listed.',
      )
      equal(await collect(store.list('nothing')), [], 'An unknown type must list nothing.')
      equal(
        sortedIds(await collect(store.list(null))),
        ['asset-1', 'g1', 'p1', 'p2', 's1'],
        '`list(null)` must return every document.',
      )
      for (const doc of await collect(store.list('post')))
        equal(doc._type, 'post', '`list` returned a document of another type.')
    },
  },
  {
    id: 'round-trip',
    group: 'reads',
    title: 'keeps every field exactly as written',
    async run(store) {
      const doc = richDoc('rich')
      await create(store, doc)
      const [read] = await store.get(['rich'])
      equal(content(read), content(doc), '`get` changed the document.')
      const [listed] = await collect(store.list('post'))
      equal(content(listed), content(doc), '`list` changed the document.')
    },
  },
  {
    id: 'copies',
    group: 'reads',
    title: 'hands out copies: changing a document after writing or reading it does not change the store',
    async run(store) {
      const doc = makeDoc('a', 'post', { title: 'Original', tags: ['one'] })
      await create(store, doc)
      doc.title = 'Changed after write'
      ;(doc.tags as string[]).push('two')
      const [first] = await store.get(['a'])
      equal(first?.title, 'Original', 'Changing the written object changed the stored document.')
      first!.title = 'Changed after read'
      ;(first!.tags as string[]).push('three')
      const [listed] = await collect(store.list(null))
      listed!.title = 'Changed after list'
      const [second] = await store.get(['a'])
      equal(second?.title, 'Original', 'Changing a returned document changed the stored document.')
      equal(second?.tags, ['one'], 'Changing a returned array changed the stored document.')
    },
  },
]

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

const writes: StoreCheck[] = [
  {
    id: 'write-empty',
    group: 'writes',
    title: 'an empty write succeeds and does nothing',
    async run(store) {
      equal(await store.write([]), { ok: true, results: [] }, '`write([])` must return ok with no results.')
    },
  },
  {
    id: 'create-rev',
    group: 'writes',
    title: '`create` assigns `_rev`, ignores an incoming one, and returns it',
    async run(store) {
      const result = await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { _rev: 'from-the-caller' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('b'), perspective: 'published' },
      ])
      check(result.ok, `The write failed: ${JSON.stringify(result.results)}`)
      equal(result.results.length, 2, 'There must be one result per mutation.')
      const a = okResult(result.results[0], 'create a')
      const b = okResult(result.results[1], 'create b')
      equal(
        [a.id, a.perspective, b.id, b.perspective],
        ['a', 'published', 'b', 'published'],
        'Wrong result ids.',
      )
      check(typeof a.rev === 'string' && a.rev.length > 0, '`create` must return the assigned `rev`.')
      check(a.rev !== 'from-the-caller', 'The store must assign `_rev`, not keep the one passed in.')
      const [docA, docB] = await store.get(['a', 'b'])
      equal(docA?._rev, a.rev, 'The stored `_rev` must be the one returned by `write`.')
      equal(docB?._rev, b.rev, 'The stored `_rev` must be the one returned by `write`.')
    },
  },
  {
    id: 'create-existing',
    group: 'writes',
    title: '`create` over an existing copy fails with `already_exists` and leaves it alone',
    async run(store) {
      await create(store, makeDoc('a', 'post', { title: 'First' }))
      const result = await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Second' }), perspective: 'published' },
      ])
      check(!result.ok, 'A create over an existing document must not be ok.')
      failedResult(result.results[0], 'already_exists', 'create over existing')
      equal((await getOne(store, 'a'))?.title, 'First', 'The existing document was changed.')
    },
  },
  {
    id: 'replace',
    group: 'writes',
    title: '`replace` swaps the whole document and assigns a new revision',
    async run(store) {
      const rev1 = await create(store, makeDoc('a', 'post', { title: 'First', subtitle: 'Gone soon' }))
      const next = makeDoc('a', 'post', { title: 'Second', _updatedAt: '2026-12-02T10:00:00.000Z' })
      const result = await store.write([{ op: 'replace', doc: next, perspective: 'published' }])
      const replaced = okResult(result.results[0], 'replace')
      check(
        typeof replaced.rev === 'string' && replaced.rev.length > 0,
        '`replace` must return the new `rev`.',
      )
      check(replaced.rev !== rev1, 'A changed document must get a new revision.')
      const stored = await getOne(store, 'a')
      equal(content(stored), content(next), '`replace` must store exactly the new document.')
      equal(stored?._rev, replaced.rev, 'The stored `_rev` must be the one returned by `write`.')
    },
  },
  {
    id: 'system-fields',
    group: 'writes',
    title: '`_updatedAt` and `_updatedBy` are kept, also when they are all a write changes',
    async run(store) {
      await create(store, makeDoc('a', 'post', { title: 'Same' }))
      const next = makeDoc('a', 'post', {
        title: 'Same',
        _updatedAt: '2026-12-03T08:00:00.000Z',
        _updatedBy: 'testkit:2',
      })
      okResult(
        (await store.write([{ op: 'replace', doc: next, perspective: 'published' }])).results[0],
        'replace',
      )
      const stored = await getOne(store, 'a')
      equal(
        [stored?._createdAt, stored?._updatedAt, stored?._updatedBy],
        [next._createdAt, next._updatedAt, next._updatedBy],
        'The system fields read back must be the ones last written.',
      )
    },
  },
  {
    id: 'missing',
    group: 'writes',
    title: '`replace` and `delete` of a missing copy fail with `not_found`',
    async run(store) {
      const replace = await store.write([{ op: 'replace', doc: makeDoc('nope'), perspective: 'published' }])
      check(!replace.ok, 'A replace of a missing document must not be ok.')
      failedResult(replace.results[0], 'not_found', 'replace missing')
      const remove = await store.write([{ op: 'delete', id: 'nope', perspective: 'published' }])
      check(!remove.ok, 'A delete of a missing document must not be ok.')
      failedResult(remove.results[0], 'not_found', 'delete missing')
      equal(await collect(store.list(null)), [], 'A failed replace must not create the document.')
    },
  },
  {
    id: 'if-rev',
    group: 'writes',
    title: '`ifRev` makes `replace` and `delete` conditional and reports the current revision',
    async run(store) {
      const rev1 = await create(store, makeDoc('a', 'post', { title: 'One' }))
      const ok = await store.write([
        { op: 'replace', doc: makeDoc('a', 'post', { title: 'Two' }), perspective: 'published', ifRev: rev1 },
      ])
      const rev2 = okResult(ok.results[0], 'replace with the current ifRev').rev!

      const stale = await store.write([
        {
          op: 'replace',
          doc: makeDoc('a', 'post', { title: 'Three' }),
          perspective: 'published',
          ifRev: rev1,
        },
      ])
      check(!stale.ok, 'A replace with a stale `ifRev` must not be ok.')
      const conflict = failedResult(stale.results[0], 'conflict', 'replace with a stale ifRev')
      equal(conflict.currentRev, rev2, 'A conflict must report the revision currently stored.')
      equal((await getOne(store, 'a'))?.title, 'Two', 'A conflicting replace changed the document.')

      const staleDelete = await store.write([
        { op: 'delete', id: 'a', perspective: 'published', ifRev: rev1 },
      ])
      failedResult(staleDelete.results[0], 'conflict', 'delete with a stale ifRev')
      check((await getOne(store, 'a')) !== null, 'A conflicting delete removed the document.')

      const remove = await store.write([{ op: 'delete', id: 'a', perspective: 'published', ifRev: rev2 }])
      okResult(remove.results[0], 'delete with the current ifRev')
      equal(await getOne(store, 'a'), null, 'The document is still there after a delete.')
    },
  },
  {
    id: 'delete',
    group: 'writes',
    title: '`delete` removes the document from `get` and `list`, and the id can be created again',
    async run(store) {
      await create(store, makeDoc('a'))
      await create(store, makeDoc('b'))
      const result = await store.write([{ op: 'delete', id: 'a', perspective: 'published' }])
      const removed = okResult(result.results[0], 'delete')
      equal([removed.id, removed.perspective], ['a', 'published'], 'Wrong delete result.')
      equal(ids(await store.get(['a', 'b'])), [null, 'b'], '`get` still returns the deleted document.')
      equal(sortedIds(await collect(store.list(null))), ['b'], '`list` still returns the deleted document.')
      await create(store, makeDoc('a', 'post', { title: 'Again' }))
      equal((await getOne(store, 'a'))?.title, 'Again', 'A deleted id must be free to create again.')
    },
  },
  {
    id: 'order',
    group: 'writes',
    title: 'applies the mutations of one write in order',
    async run(store) {
      const result = await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { step: 1 }), perspective: 'published' },
        { op: 'replace', doc: makeDoc('a', 'post', { step: 2 }), perspective: 'published' },
        { op: 'delete', id: 'a', perspective: 'published' },
        { op: 'create', doc: makeDoc('a', 'post', { step: 4 }), perspective: 'published' },
      ])
      check(result.ok, `The write failed: ${JSON.stringify(result.results)}`)
      equal(result.results.length, 4, 'There must be one result per mutation.')
      equal((await getOne(store, 'a'))?.step, 4, 'The mutations were not applied in order.')
    },
  },
  {
    id: 'stop-at-failure',
    group: 'writes',
    title: 'stops at the first failure and never attempts the mutations after it',
    async run(store) {
      const result = await store.write([
        { op: 'create', doc: makeDoc('a'), perspective: 'published' },
        { op: 'replace', doc: makeDoc('missing'), perspective: 'published' },
        { op: 'create', doc: makeDoc('c'), perspective: 'published' },
      ])
      check(!result.ok, 'A write with a failing mutation must not be ok.')
      equal(result.results.length, 2, 'Results must end at the first failure.')
      okResult(result.results[0], 'the mutation before the failure')
      failedResult(result.results[1], 'not_found', 'the failing mutation')
      equal(await getOne(store, 'c'), null, 'A mutation after the failure was applied.')
    },
  },
  {
    id: 'atomic',
    group: 'writes',
    title: 'with `transactions`, a failed write applies nothing',
    applies: (caps) => caps.transactions,
    async run(store) {
      await create(store, makeDoc('existing', 'post', { title: 'Before' }))
      const result = await store.write([
        { op: 'create', doc: makeDoc('a'), perspective: 'published' },
        { op: 'replace', doc: makeDoc('existing', 'post', { title: 'After' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('existing'), perspective: 'published' },
      ])
      check(!result.ok, 'The write must fail.')
      equal(result.results.length, 3, 'Results must run up to and include the failure.')
      failedResult(result.results[2], 'already_exists', 'the failing mutation')
      equal(await getOne(store, 'a'), null, 'A failed transaction left a created document behind.')
      equal(
        (await getOne(store, 'existing'))?.title,
        'Before',
        'A failed transaction left a replace applied.',
      )
    },
  },
  {
    id: 'not-atomic',
    group: 'writes',
    title: 'without `transactions`, the mutations before a failure stay applied',
    applies: (caps) => !caps.transactions,
    async run(store) {
      await create(store, makeDoc('existing'))
      const result = await store.write([
        { op: 'create', doc: makeDoc('a'), perspective: 'published' },
        { op: 'create', doc: makeDoc('existing'), perspective: 'published' },
      ])
      check(!result.ok, 'The write must fail.')
      okResult(result.results[0], 'the mutation before the failure')
      failedResult(result.results[1], 'already_exists', 'the failing mutation')
      check(
        (await getOne(store, 'a')) !== null,
        'A store without transactions must keep the mutations before a failure, as its results report.',
      )
    },
  },
]

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

const drafts: StoreCheck[] = [
  {
    id: 'drafts-separate',
    group: 'drafts',
    title: 'keeps draft and published copies of one id apart',
    applies: (caps) => caps.drafts,
    async run(store) {
      const result = await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Live' }), perspective: 'published' },
        {
          op: 'create',
          doc: makeDoc('a', 'post', { title: 'Working', _baseRev: 'x' }),
          perspective: 'draft',
        },
        { op: 'create', doc: makeDoc('b', 'page', { title: 'Never published' }), perspective: 'draft' },
      ])
      check(result.ok, `The write failed: ${JSON.stringify(result.results)}`)
      equal(okResult(result.results[1], 'create draft').perspective, 'draft', 'Wrong result perspective.')
      equal((await getOne(store, 'a'))?.title, 'Live', 'The published copy is wrong.')
      equal((await getOne(store, 'a', 'draft'))?.title, 'Working', 'The draft copy is wrong.')
      equal((await getOne(store, 'a', 'draft'))?._baseRev, 'x', 'The draft lost `_baseRev`.')
      equal(await getOne(store, 'b'), null, 'A draft-only document must not have a published copy.')
      equal(
        (await store.get(['a', 'b'], { perspective: 'draft' })).map((d) => d?.title),
        ['Working', 'Never published'],
        '`get` with `draft` must return draft copies only.',
      )
      equal(
        sortedIds(await collect(store.list(null))),
        ['a'],
        '`list` of published must hold published only.',
      )
      equal(
        sortedIds(await collect(store.list(null, { perspective: 'draft' }))),
        ['a', 'b'],
        '`list` with `draft` must return every draft copy.',
      )
      equal(
        sortedIds(await collect(store.list('page', { perspective: 'draft' }))),
        ['b'],
        'Draft list by type.',
      )
      equal(sortedIds(await collect(store.list('page'))), [], 'No published page exists.')
    },
  },
  {
    id: 'drafts-revisions',
    group: 'drafts',
    title: 'tracks a revision per copy, and `ifRev` checks the copy being written',
    applies: (caps) => caps.drafts,
    async run(store) {
      const published = await create(store, makeDoc('a', 'post', { title: 'Live' }))
      const draft = await create(store, makeDoc('a', 'post', { title: 'Working' }), 'draft')
      const wrong = await store.write([
        { op: 'replace', doc: makeDoc('a', 'post', { title: 'X' }), perspective: 'draft', ifRev: published },
      ])
      if (published !== draft)
        failedResult(wrong.results[0], 'conflict', 'draft replace with the published ifRev')
      const right = await store.write([
        { op: 'replace', doc: makeDoc('a', 'post', { title: 'Y' }), perspective: 'draft', ifRev: draft },
      ])
      okResult(right.results[0], 'draft replace with the draft ifRev')
      equal((await getOne(store, 'a'))?._rev, published, 'Changing the draft changed the published revision.')
    },
  },
  {
    id: 'drafts-delete',
    group: 'drafts',
    title: 'deleting one copy leaves the other',
    applies: (caps) => caps.drafts,
    async run(store) {
      await create(store, makeDoc('a', 'post', { title: 'Live' }))
      await create(store, makeDoc('a', 'post', { title: 'Working' }), 'draft')
      okResult(
        (await store.write([{ op: 'delete', id: 'a', perspective: 'draft' }])).results[0],
        'delete the draft',
      )
      equal((await getOne(store, 'a'))?.title, 'Live', 'Deleting the draft removed the published copy.')
      equal(await getOne(store, 'a', 'draft'), null, 'The draft is still there.')
      await create(store, makeDoc('a', 'post', { title: 'Working' }), 'draft')
      okResult(
        (await store.write([{ op: 'delete', id: 'a', perspective: 'published' }])).results[0],
        'unpublish',
      )
      equal(await getOne(store, 'a'), null, 'The published copy is still there.')
      equal((await getOne(store, 'a', 'draft'))?.title, 'Working', 'Unpublishing removed the draft.')
      failedResult(
        (await store.write([{ op: 'replace', doc: makeDoc('a'), perspective: 'published' }])).results[0],
        'not_found',
        'replace of a published copy that only exists as a draft',
      )
    },
  },
  {
    id: 'drafts-publish',
    group: 'drafts',
    title: 'a publish (write published, delete draft) is one write',
    applies: (caps) => caps.drafts,
    async run(store) {
      const draftRev = await create(store, makeDoc('a', 'post', { title: 'Ready' }), 'draft')
      const result = await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Ready' }), perspective: 'published' },
        { op: 'delete', id: 'a', perspective: 'draft', ifRev: draftRev },
      ])
      check(result.ok, `Publishing failed: ${JSON.stringify(result.results)}`)
      equal((await getOne(store, 'a'))?.title, 'Ready', 'The published copy is missing.')
      equal(await getOne(store, 'a', 'draft'), null, 'The draft is still there.')
    },
  },
  {
    id: 'no-drafts',
    group: 'drafts',
    title: 'without `drafts`, a draft write is refused and nothing is stored',
    applies: (caps) => !caps.drafts,
    async run(store) {
      let refused = false
      try {
        const result = await store.write([{ op: 'create', doc: makeDoc('a'), perspective: 'draft' }])
        refused = !result.ok
      } catch {
        refused = true
      }
      check(refused, 'A store without drafts must refuse a draft write, by throwing or with ok: false.')
      equal(await getOne(store, 'a'), null, 'A refused draft write was stored as published.')
      equal(await collect(store.list(null)), [], 'A refused draft write was stored.')

      // A write that throws reports no results, so it must not have applied anything.
      let threw = false
      let reported: WriteResult | undefined
      try {
        reported = await store.write([
          { op: 'create', doc: makeDoc('b'), perspective: 'published' },
          { op: 'create', doc: makeDoc('c'), perspective: 'draft' },
        ])
      } catch {
        threw = true
      }
      if (threw) equal(await collect(store.list(null)), [], 'A write that threw left part of itself applied.')
      else check(reported && !reported.ok, 'A write with a draft mutation must not be ok.')
    },
  },
]

// ---------------------------------------------------------------------------
// Optional capabilities
// ---------------------------------------------------------------------------

const optional: StoreCheck[] = [
  {
    id: 'history',
    group: 'history',
    title: 'records each change newest first, with actor, operation, time and revision',
    applies: (caps) => caps.history,
    async run(store) {
      const created = await store.write(
        [{ op: 'create', doc: makeDoc('a', 'post', { n: 1 }), perspective: 'published' }],
        {
          actor: 'github:1',
          operation: 'document.create',
        },
      )
      const rev1 = okResult(created.results[0], 'create').rev!
      const patch: PatchStep[] = [{ set: { path: ['n'], value: 2, expect: 1 } }]
      const replaced = await store.write(
        [{ op: 'replace', doc: makeDoc('a', 'post', { n: 2 }), perspective: 'published', ifRev: rev1 }],
        { actor: 'github:2', operation: 'document.patch', patches: { a: patch } },
      )
      const rev2 = okResult(replaced.results[0], 'replace').rev!
      await create(store, makeDoc('other'))

      const entries = await collect(store.history!('a'))
      check(entries.length >= 2, `Expected at least 2 history entries for "a", found ${entries.length}.`)
      const [newest, older] = entries
      equal([newest!.rev, older!.rev], [rev2, rev1], 'History must list revisions newest first.')
      for (const entry of entries) {
        equal(entry.id, 'a', 'History returned an entry for another document.')
        check(isDatetime(entry.time), `History time "${entry.time}" must be an ISO datetime.`)
        check(typeof entry.actor === 'string' && entry.actor.length > 0, 'History entries need an actor.')
        check(
          typeof entry.operation === 'string' && entry.operation.length > 0,
          'History entries need an operation.',
        )
      }
      equal(
        [newest!.actor, newest!.operation],
        ['github:2', 'document.patch'],
        'The newest entry lost its actor.',
      )
      equal(
        [older!.actor, older!.operation],
        ['github:1', 'document.create'],
        'The oldest entry lost its actor.',
      )
      if (newest!.patch !== undefined)
        equal(newest!.patch, patch, 'A recorded patch must be the one written.')
      if (newest!.doc !== undefined) equal(newest!.doc.n, 2, 'The document at a revision is wrong.')
      equal(await collect(store.history!('never-written')), [], 'An unknown id must have no history.')
    },
  },
  {
    id: 'history-off',
    group: 'history',
    title: 'leaves a write with `history: false` out of history, and still applies it',
    applies: (caps) => caps.history,
    async run(store) {
      const options = { actor: 'system:queue', operation: 'queue.run', history: false }
      const write = async (mutation: Mutation) => {
        const { ok } = await store.write([mutation], options)
        check(ok, 'A write with `history: false` must be applied.')
      }
      const read = () => store.get(['a'], { perspective: 'published' })
      await write({ op: 'create', doc: makeDoc('a', 'post', { n: 1 }), perspective: 'published' })
      await write({ op: 'replace', doc: makeDoc('a', 'post', { n: 2 }), perspective: 'published' })
      equal((await read())[0]?.n, 2, 'A write with `history: false` was lost.')
      await write({ op: 'delete', id: 'a', perspective: 'published' })
      equal(await read(), [null], 'A delete with `history: false` was lost.')
      equal(await collect(store.history!('a')), [], 'A write with `history: false` was recorded.')
    },
  },
  {
    id: 'watch',
    group: 'watch',
    title: 'reports the ids a write changed, and stops after unsubscribe',
    applies: (caps) => caps.watch,
    async run(store, env) {
      const seen: string[][] = []
      const unsubscribe = store.watch!((changed) => seen.push([...changed]))
      check(typeof unsubscribe === 'function', '`watch` must return an unsubscribe function.')
      try {
        await store.write([
          { op: 'create', doc: makeDoc('a'), perspective: 'published' },
          { op: 'create', doc: makeDoc('b'), perspective: 'published' },
        ])
        const reported = () => new Set(seen.flat())
        check(
          await eventually(() => reported().has('a') && reported().has('b'), env.timeoutMs),
          `\`watch\` did not report "a" and "b" within ${env.timeoutMs} ms. Reported: ${JSON.stringify(seen)}`,
        )
      } finally {
        unsubscribe()
      }
      const before = seen.length
      await store.write([{ op: 'create', doc: makeDoc('c'), perspective: 'published' }])
      await delay(Math.min(env.timeoutMs, 200))
      check(!seen.slice(before).flat().includes('c'), '`watch` kept reporting after unsubscribe.')
    },
  },
  {
    id: 'version',
    group: 'version',
    title: 'has a version token that holds still between writes and changes on every write',
    applies: (caps) => caps.version,
    async run(store) {
      const v1 = await store.version!()
      check(typeof v1 === 'string' && v1.length > 0, '`version` must return a non-empty string.')
      equal(await store.version!(), v1, '`version` changed without a write.')
      await store.get(['a'])
      await collect(store.list(null))
      equal(await store.version!(), v1, 'Reads changed the version.')
      await create(store, makeDoc('a'))
      const v2 = await store.version!()
      check(v2 !== v1, '`version` must change after a create.')
      await store.write([{ op: 'replace', doc: makeDoc('a', 'post', { n: 1 }), perspective: 'published' }])
      const v3 = await store.version!()
      check(v3 !== v2, '`version` must change after a replace.')
      await store.write([{ op: 'delete', id: 'a', perspective: 'published' }])
      check((await store.version!()) !== v3, '`version` must change after a delete.')
    },
  },
  {
    id: 'search',
    group: 'search',
    title: 'finds documents by a word they contain, and filters by type',
    applies: (caps) => caps.search,
    async run(store) {
      await store.write([
        {
          op: 'create',
          doc: makeDoc('z1', 'post', { title: 'The zebra crossing' }),
          perspective: 'published',
        },
        {
          op: 'create',
          doc: makeDoc('z2', 'page', { title: 'About zebras and zebra' }),
          perspective: 'published',
        },
        { op: 'create', doc: makeDoc('n1', 'post', { title: 'Nothing striped' }), perspective: 'published' },
      ])
      const all = await store.search!('zebra', {})
      const found = all.hits.map((hit) => hit.id)
      check(found.includes('z1') && found.includes('z2'), `Search missed matches: ${JSON.stringify(found)}`)
      check(!found.includes('n1'), 'Search returned a document without the term.')
      const posts = await store.search!('zebra', { types: ['post'] })
      equal(
        posts.hits.map((hit) => hit.id),
        ['z1'],
        'Search with `types` must only return documents of those types.',
      )
    },
  },
]

const references: StoreCheck[] = [
  {
    id: 'referencing',
    group: 'references',
    title: 'a store with `referencing` lists the documents that point at an id, in exactly one perspective',
    async run(store) {
      if (!store.referencing) return
      const drafts = store.capabilities.drafts
      await store.write([
        { op: 'create', doc: makeDoc('ada', 'person'), perspective: 'published' },
        {
          op: 'create',
          doc: makeDoc('direct', 'post', { author: { _ref: 'ada' } }),
          perspective: 'published',
        },
        {
          op: 'create',
          doc: makeDoc('nested', 'post', { body: [{ _key: 'k', items: [{ link: { _ref: 'ada' } }] }] }),
          perspective: 'published',
        },
        {
          op: 'create',
          doc: makeDoc('other', 'post', { author: { _ref: 'grace' } }),
          perspective: 'published',
        },
        {
          op: 'create',
          doc: makeDoc('moving', 'post', { author: { _ref: 'ada' } }),
          perspective: 'published',
        },
      ])
      equal(
        sortedIds(await store.referencing('ada')),
        ['direct', 'moving', 'nested'],
        '`referencing` must find references at any depth, and only those to the id asked for.',
      )
      const direct = (await store.referencing('ada')).find((doc) => doc._id === 'direct')
      equal(
        content(direct),
        content(makeDoc('direct', 'post', { author: { _ref: 'ada' } })),
        '`referencing` must return whole documents.',
      )
      await store.write([
        {
          op: 'replace',
          doc: makeDoc('moving', 'post', { author: { _ref: 'grace' } }),
          perspective: 'published',
        },
        { op: 'delete', id: 'nested', perspective: 'published' },
      ])
      equal(
        sortedIds(await store.referencing('ada')),
        ['direct'],
        'A replace or delete must update the references.',
      )
      equal(await store.referencing('nobody'), [], 'An id nothing points at must have no referrers.')
      if (!drafts) return
      await store.write([
        { op: 'create', doc: makeDoc('direct', 'post', { author: { _ref: 'grace' } }), perspective: 'draft' },
        { op: 'create', doc: makeDoc('wip', 'post', { author: { _ref: 'ada' } }), perspective: 'draft' },
      ])
      equal(
        sortedIds(await store.referencing('ada', { perspective: 'published' })),
        ['direct'],
        "A draft that drops a reference must not disturb the published copy's.",
      )
      equal(
        sortedIds(await store.referencing('ada', { perspective: 'draft' })),
        ['wip'],
        '`referencing` in the draft perspective must return draft copies only.',
      )
    },
  },
]

// ---------------------------------------------------------------------------
// Query pushdown
// ---------------------------------------------------------------------------

const POSTS = [
  makeDoc('p1', 'post', { title: 'Alpha', rank: 3, tags: ['a'] }),
  makeDoc('p2', 'post', { title: 'Beta', rank: 1, tags: ['b'] }),
  makeDoc('p3', 'post', { title: 'Gamma', rank: 2, tags: ['a', 'b'] }),
  makeDoc('p4', 'post', { title: 'Delta', rank: 5 }),
  makeDoc('g1', 'page', { title: 'Alpha page', rank: 4 }),
]

async function seedPosts(store: DocumentStore) {
  const result = await store.write(
    POSTS.map((doc) => ({ op: 'create', doc, perspective: 'published' }) as const),
  )
  check(result.ok, `Setup failed: ${JSON.stringify(result.results)}`)
}

/** Runs `q`. Returns null when the store answers Unsupported, which it may do for anything but the simplest query. */
async function pushdown(store: DocumentStore, q: Query) {
  const result = await store.query!(q)
  if (result === Unsupported) return null
  check(
    typeof result === 'object' && result !== null && Array.isArray(result.documents),
    '`query` must return `{ documents }` or `Unsupported`.',
  )
  return result
}

const queries: StoreCheck[] = [
  {
    id: 'query-basic',
    group: 'query',
    title: 'answers a query on one type with whole documents',
    applies: (caps) => caps.query,
    async run(store) {
      await seedPosts(store)
      const result = await pushdown(store, { from: 'post' })
      check(
        result,
        'A store that declares `query` must answer `{ from: type }` itself, not return Unsupported.',
      )
      equal(sortedIds(result.documents), ['p1', 'p2', 'p3', 'p4'], 'Wrong documents for `{ from: "post" }`.')
      const p1 = result.documents.find((doc) => doc._id === 'p1')
      equal(content(p1), content(POSTS[0]), '`query` must return whole documents.')
    },
  },
  {
    id: 'query-filter-sort-page',
    group: 'query',
    title: 'filters, sorts, pages and counts correctly when it answers',
    applies: (caps) => caps.query,
    async run(store) {
      await seedPosts(store)
      const cases: Array<[Query, string[], number?]> = [
        [{ from: 'post', where: { title: 'Beta' } }, ['p2']],
        [{ from: 'post', where: { rank: { gte: 2, lt: 5 } }, orderBy: [{ field: 'rank' }] }, ['p3', 'p1']],
        [{ from: 'post', where: { tags: { contains: 'a' } }, orderBy: [{ field: '_id' }] }, ['p1', 'p3']],
        [{ from: 'post', where: { tags: { exists: false } } }, ['p4']],
        [
          { from: 'post', where: { $or: [{ rank: 1 }, { rank: 5 }] }, orderBy: [{ field: 'rank' }] },
          ['p2', 'p4'],
        ],
        [{ from: 'post', where: { $not: { rank: { gt: 1 } } } }, ['p2']],
        [{ from: 'post', orderBy: [{ field: 'rank', direction: 'desc' }], limit: 2 }, ['p4', 'p1']],
        [{ from: 'post', orderBy: [{ field: 'rank' }], limit: 2, offset: 1 }, ['p3', 'p1']],
        [{ from: 'post', orderBy: [{ field: 'rank' }], limit: 1, count: true }, ['p2'], 4],
        [
          { from: ['post', 'page'], where: { title: { startsWith: 'Alpha' } }, orderBy: [{ field: 'rank' }] },
          ['p1', 'g1'],
        ],
      ]
      for (const [q, expected, count] of cases) {
        const result = await pushdown(store, q)
        if (!result) continue
        const got = result.documents.map((doc) => doc._id)
        const ordered = q.orderBy !== undefined
        equal(
          ordered ? got : got.sort(),
          ordered ? expected : [...expected].sort(),
          `Wrong result for ${JSON.stringify(q)}`,
        )
        if (count !== undefined) equal(result.count, count, `Wrong count for ${JSON.stringify(q)}`)
      }
    },
  },
  {
    id: 'query-perspective',
    group: 'query',
    title: 'a draft-perspective query shows the draft where one exists, else the published copy',
    applies: (caps) => caps.query && caps.drafts,
    async run(store) {
      await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Live' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Working' }), perspective: 'draft' },
        { op: 'create', doc: makeDoc('b', 'post', { title: 'Only live' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('c', 'post', { title: 'Only draft' }), perspective: 'draft' },
      ])
      const published = await pushdown(store, {
        from: 'post',
        perspective: 'published',
        orderBy: [{ field: '_id' }],
      })
      if (published)
        equal(
          published.documents.map((d) => d.title),
          ['Live', 'Only live'],
          'Published query is wrong.',
        )
      const draft = await pushdown(store, { from: 'post', perspective: 'draft', orderBy: [{ field: '_id' }] })
      if (draft)
        equal(
          draft.documents.map((d) => d.title),
          ['Working', 'Only live', 'Only draft'],
          'A draft query must overlay drafts on published copies.',
        )
    },
  },
  {
    id: 'query-status',
    group: 'query',
    title: 'a top-level `_status` in a draft query keeps documents with, or without, a draft copy',
    applies: (caps) => caps.query && caps.drafts,
    async run(store) {
      await store.write([
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Live' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('a', 'post', { title: 'Working' }), perspective: 'draft' },
        { op: 'create', doc: makeDoc('b', 'post', { title: 'Only live' }), perspective: 'published' },
        { op: 'create', doc: makeDoc('c', 'post', { title: 'Only draft' }), perspective: 'draft' },
      ])
      const cases: Array<[Query, string[]]> = [
        [{ from: 'post', perspective: 'draft', where: { _status: 'draft' } }, ['Working', 'Only draft']],
        [{ from: 'post', perspective: 'draft', where: { _status: 'published' } }, ['Only live']],
        [{ from: 'post', perspective: 'draft', where: { _status: 'draft', title: 'Working' } }, ['Working']],
        [{ from: 'post', perspective: 'draft', where: { _status: 'published', title: 'Live' } }, []],
      ]
      for (const [q, expected] of cases) {
        // Unsupported is a fine answer. Treating `_status` as a stored field is not.
        const result = await pushdown(store, { ...q, orderBy: [{ field: '_id' }], count: true })
        if (!result) continue
        equal(
          result.documents.map((d) => d.title),
          expected,
          `Wrong result for ${JSON.stringify(q)}`,
        )
        equal(result.count, expected.length, `Wrong count for ${JSON.stringify(q)}`)
      }
    },
  },
  {
    id: 'query-unsupported',
    group: 'query',
    title: 'returns Unsupported, rather than a wrong answer, for a query it cannot translate',
    applies: (caps) => caps.query,
    async run(store) {
      await seedPosts(store)
      const odd: Query = {
        from: 'post',
        where: { $and: [{ title: { contains: 'a' } }, { $not: { rank: { lt: 3 } } }] },
      }
      const result = await pushdown(store, odd)
      if (result) equal(sortedIds(result.documents), ['p1', 'p4'], `Wrong result for ${JSON.stringify(odd)}`)
      check(
        !(await rejects(() => store.query!({ from: 'nothing' }))),
        'A query on an unknown type must not throw.',
      )
    },
  },
]

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

async function seedAggregates(store: DocumentStore) {
  const post = (id: string, fields: Record<string, unknown>) => makeDoc(id, 'post', fields)
  const result = await store.write([
    {
      op: 'create',
      doc: post('a1', { category: 'news', at: '2026-01-05T10:00:00.000Z', rank: 2 }),
      perspective: 'published',
    },
    {
      op: 'create',
      doc: post('a2', { category: 'news', at: '2026-01-20T23:59:59.999Z', rank: 4 }),
      perspective: 'published',
    },
    {
      op: 'create',
      doc: post('a3', { category: 'tips', at: '2026-02-01T00:00:00.000Z', rank: 3 }),
      perspective: 'published',
    },
    // A value of the wrong type counts as no value, as a key and as a figure.
    {
      op: 'create',
      doc: post('a4', { at: '2025-12-31T23:00:00.000Z', rank: '7' }),
      perspective: 'published',
    },
  ])
  check(result.ok, `Setup failed: ${JSON.stringify(result.results)}`)
}

async function seedAggregateDrafts(store: DocumentStore) {
  const result = await store.write([
    {
      op: 'create',
      doc: makeDoc('a2', 'post', { category: 'news', at: '2026-01-20T23:59:59.999Z', rank: 10 }),
      perspective: 'draft',
    },
    { op: 'create', doc: makeDoc('a5', 'post', { category: 'tips', rank: 1 }), perspective: 'draft' },
  ])
  check(result.ok, `Setup failed: ${JSON.stringify(result.results)}`)
}

const BY_MONTH: Query = {
  from: 'post',
  aggregate: { groupBy: [{ field: 'at', by: 'month' }], sum: ['rank'], avg: ['rank'] },
  perspective: 'published',
}
const BY_MONTH_ROWS: AggregateRow[] = [
  { group: { at: '2025-12' }, count: 1, sum: { rank: 0 }, avg: { rank: null } },
  { group: { at: '2026-01' }, count: 2, sum: { rank: 6 }, avg: { rank: 3 } },
  { group: { at: '2026-02' }, count: 1, sum: { rank: 3 }, avg: { rank: 3 } },
]

const aggregates: StoreCheck[] = [
  {
    id: 'aggregate-engine',
    group: 'aggregate',
    title: 'counts and sums by group through core, the same on every store',
    async run(store) {
      await seedAggregates(store)
      const engine = createQueryEngine({ schema: KIT_SCHEMA, store })
      try {
        const rows = async (q: Query) => (await engine.execute(q)).items
        equal(await rows(BY_MONTH), BY_MONTH_ROWS, 'Wrong groups by month.')
        equal(
          await rows({ from: 'post', aggregate: { groupBy: [{ field: 'at', by: 'year' }] } }),
          [
            { group: { at: '2025' }, count: 1 },
            { group: { at: '2026' }, count: 3 },
          ],
          'Wrong groups by year.',
        )
        equal(
          await rows({ from: 'post', where: { rank: { gte: 3 } }, aggregate: {} }),
          [{ group: {}, count: 2 }],
          'An aggregate must count only what the filter keeps.',
        )
        equal(
          await rows({ from: 'page', aggregate: {} }),
          [{ group: {}, count: 0 }],
          'Wrong count of nothing.',
        )
        // Pages of groups, ordered by count and then by key, with documents without a value last.
        const seen: unknown[] = []
        let q: Query = {
          from: 'post',
          aggregate: { groupBy: ['category'] },
          orderBy: [{ field: 'count', direction: 'desc' }],
          limit: 1,
        }
        for (let page = 0; page < 5; page++) {
          const result = await engine.execute(q)
          seen.push(...result.items)
          if (!result.cursor) break
          q = { ...q, cursor: result.cursor }
        }
        equal(
          seen,
          [
            { group: { category: 'news' }, count: 2 },
            { group: { category: 'tips' }, count: 1 },
            { group: { category: null }, count: 1 },
          ],
          'Wrong pages of groups.',
        )
        if (store.capabilities.drafts) {
          await seedAggregateDrafts(store)
          engine.invalidate()
          equal(
            await rows({
              from: 'post',
              perspective: 'draft',
              aggregate: { groupBy: ['category'], min: ['rank'], max: ['rank'] },
            }),
            [
              { group: { category: 'news' }, count: 2, min: { rank: 2 }, max: { rank: 10 } },
              { group: { category: 'tips' }, count: 2, min: { rank: 1 }, max: { rank: 3 } },
              { group: { category: null }, count: 1, min: { rank: null }, max: { rank: null } },
            ],
            'A draft aggregate must count the draft where one exists, else the published copy.',
          )
        }
      } finally {
        engine.close()
      }
    },
  },
  {
    id: 'aggregate-pushdown',
    group: 'aggregate',
    title: 'answers an aggregate with `groups` when it declares `aggregate`',
    applies: (caps) => caps.query && caps.aggregate === true,
    async run(store) {
      await seedAggregates(store)
      const result = await pushdown(store, { ...BY_MONTH, limit: 2 })
      if (!result) return
      check(Array.isArray(result.groups), 'A store that declares `aggregate` must answer with `groups`.')
      equal(result.documents, [], 'An aggregate answer holds no documents.')
      equal(result.groups, BY_MONTH_ROWS.slice(0, 2), 'Wrong groups.')
      check(typeof result.cursor === 'string', 'A page of groups with more after it needs a cursor.')
      const next = await pushdown(store, { ...BY_MONTH, limit: 2, cursor: result.cursor! })
      if (next) equal(next.groups, BY_MONTH_ROWS.slice(2), 'Wrong groups on the second page.')
    },
  },
]

/** Every check the kit runs against a document store, in order. */
export const STORE_CHECKS: readonly StoreCheck[] = [
  ...basics,
  ...writes,
  ...drafts,
  ...optional,
  ...references,
  ...queries,
  ...aggregates,
]
