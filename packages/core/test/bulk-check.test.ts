/**
 * `vandra check` and migrations validate every document. Their uniqueness
 * check must not list the whole type again for each document, which made a
 * check of 5,000 documents take minutes.
 */
import { describe, expect, it } from 'vitest'
import {
  checkStore,
  createCore,
  defineMigration,
  defineSchema,
  defineType,
  f,
  runMigrations,
} from '../src/index.js'
import { doc } from './operations/helpers.js'
import { testStore } from './operations/store.js'

const schema = defineSchema({
  types: [
    defineType({
      name: 'item',
      fields: {
        slug: f.string().required().unique(),
        size: f.number(),
        shelf: f.string().unique({ scope: ['room'] }),
        room: f.string(),
      },
    }),
  ],
})

function counted(documents: ReturnType<typeof doc>[]) {
  const store = testStore({ documents })
  const list = store.list.bind(store)
  const calls = { list: 0 }
  store.list = (type, opts) => {
    calls.list++
    return list(type, opts)
  }
  return { store, calls }
}

const items = (count: number) =>
  Array.from({ length: count }, (_, n) => doc(`item-${n}`, 'item', { slug: `slug-${n}`, size: n }))

describe('checking many documents', () => {
  it('reads the store a fixed number of times, and still finds clashes', async () => {
    const { store, calls } = counted([
      ...items(300),
      doc('dup', 'item', { slug: 'slug-7' }),
      doc('s1', 'item', { slug: 's1', shelf: 'top', room: 'a' }),
      doc('s2', 'item', { slug: 's2', shelf: 'top', room: 'b' }),
      doc('s3', 'item', { slug: 's3', shelf: 'top', room: 'a' }),
    ])
    const report = await checkStore({ schema, store })
    expect(calls.list).toBeLessThanOrEqual(4)
    const unique = report.errors.filter((error) => error.message.includes('already has this value'))
    expect(unique.map((error) => error.id).sort()).toEqual(['dup', 'item-7', 's1', 's3'])
  })

  it('migrates with one read of each type per migration, and refuses a clash it would make', async () => {
    const { store, calls } = counted(items(300))
    const grow = defineMigration({
      name: 'grow',
      types: ['item'],
      up: (item) => ({ ...item, size: Number(item.size) + 1 }),
    })
    const report = await runMigrations({ schema, store }, [grow], { dryRun: true })
    expect(report.migrations[0]!.changes).toHaveLength(300)
    expect(calls.list).toBeLessThanOrEqual(6)

    const clash = defineMigration({
      name: 'clash',
      types: ['item'],
      up: (item) => (item._id === 'item-1' ? { ...item, slug: 'slug-2' } : undefined),
    })
    const refused = await runMigrations({ schema, store }, [clash], { dryRun: true })
    expect(refused.migrations[0]!.status).toBe('failed')
    expect(refused.migrations[0]!.problems.map((problem) => problem.id)).toEqual(['item-1'])
  })

  it('refuses a migration that gives two documents one value, and allows one that swaps two', async () => {
    const titled = [doc('a', 'item', { slug: 'About Us' }), doc('b', 'item', { slug: 'ABOUT US' })]
    const lower = defineMigration({
      name: 'lower',
      types: ['item'],
      up: (item) => ({ ...item, slug: String(item.slug).toLowerCase() }),
    })
    for (const dryRun of [true, false]) {
      const store = testStore({ documents: titled })
      const refused = await runMigrations({ schema, store }, [lower], { dryRun })
      expect(refused.migrations[0]!.status).toBe('failed')
      expect(refused.migrations[0]!.problems.map((problem) => problem.id).sort()).toEqual(['a', 'b'])
      expect((await store.get(['a']))[0]!.slug).toBe('About Us')
    }

    const store = testStore({
      documents: [doc('x', 'item', { slug: 'one' }), doc('y', 'item', { slug: 'two' })],
    })
    const swap = defineMigration({
      name: 'swap',
      types: ['item'],
      up: (item) => ({ ...item, slug: item.slug === 'one' ? 'two' : 'one' }),
    })
    const swapped = await runMigrations({ schema, store }, [swap])
    expect(swapped.migrations[0]!.status).toBe('applied')
    expect((await store.get(['x', 'y'])).map((item) => item!.slug)).toEqual(['two', 'one'])
    expect((await checkStore({ schema, store })).ok).toBe(true)
  })

  it('publishes many documents with one read of the type, and still finds a clash with a published one', async () => {
    const drafts = Array.from({ length: 120 }, (_, n) => doc(`d-${n}`, 'item', { slug: `new-${n}` }))
    const { store, calls } = counted([doc('held', 'item', { slug: 'taken' })])
    await store.write(drafts.map((draft) => ({ op: 'create', doc: draft, perspective: 'draft' })))
    const core = createCore({ schema, store })
    const actor = { id: 'test:editor', kind: 'person' as const, claims: {} }
    const all = drafts.map((draft) => ({ id: draft._id }))
    calls.list = 0
    const done = await core.call('documents.publish', { documents: all, dryRun: true }, { actor })
    expect(done.published).toHaveLength(120)
    expect(calls.list).toBeLessThanOrEqual(3)

    const [last] = await store.get(['d-119'], { perspective: 'draft' })
    await store.write([{ op: 'replace', doc: { ...last!, slug: 'taken' }, perspective: 'draft' }])
    const refused = await core
      .call('documents.publish', { documents: all, dryRun: true }, { actor })
      .catch((error: Error) => error)
    expect(String((refused as Error).message)).toMatch(/d-119|validation|valid/i)
    expect(refused).toBeInstanceOf(Error)
  })
})
