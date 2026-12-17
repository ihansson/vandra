/**
 * `vandra check` and migrations validate every document. Their uniqueness
 * check must not list the whole type again for each document, which made a
 * check of 5,000 documents take minutes.
 */
import { describe, expect, it } from 'vitest'
import { checkStore, defineMigration, defineSchema, defineType, f, runMigrations } from '../src/index.js'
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
})
