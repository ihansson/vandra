import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defineSchema, defineType, f, type StoredDocument } from '@vandracms/core'
import { afterAll, describe, expect, it } from 'vitest'
import { runLifecycle } from '../../store-sql/test-support/lifecycle.js'
import { runUniqueGuard } from '../../store-sql/test-support/unique.js'
import { type SyncDatabase, sqliteStore } from '../src/index.js'

const folders: string[] = []
afterAll(() => Promise.all(folders.map((dir) => rm(dir, { recursive: true, force: true }))))

async function file(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'vandra-store-sqlite-'))
  folders.push(dir)
  // The folder below does not exist yet. The store makes it.
  return path.join(dir, 'data', 'content.db')
}

const doc = (id: string, fields: Record<string, unknown> = {}): StoredDocument => ({
  _id: id,
  _type: 'post',
  _rev: '',
  _createdAt: '2026-12-01T09:30:00.000Z',
  _updatedAt: '2026-12-01T09:30:00.000Z',
  _updatedBy: 'test:1',
  ...fields,
})
const create = (id: string, fields?: Record<string, unknown>) =>
  ({ op: 'create', doc: doc(id, fields), perspective: 'published' }) as const

runLifecycle({ name: 'sqlite', create: async () => sqliteStore({ path: ':memory:' }) })
runUniqueGuard({ name: 'sqlite', create: async () => sqliteStore({ path: ':memory:' }) })

describe('the uniqueness guard at size', () => {
  it('looks up the unique values of a write once per field, not once per document', async () => {
    const schema = defineSchema({
      types: [defineType({ name: 'page', fields: { slug: f.string().unique(), code: f.number().unique() } })],
    })
    const database = new DatabaseSync(':memory:')
    const lookups: string[] = []
    const counted: SyncDatabase = {
      exec: (text) => database.exec(text),
      close: () => database.close(),
      prepare(text) {
        const statement = database.prepare(text)
        return {
          all(...params) {
            if (text.includes('SELECT d.id, d.doc FROM')) lookups.push(text)
            return statement.all(...params)
          },
          run: (...params) => statement.run(...params),
        }
      },
    }
    const store = sqliteStore({ database: counted, schema })
    const page = (n: number, slug = `s${n}`) => ({
      op: 'create' as const,
      perspective: 'published' as const,
      doc: { ...doc(`p${n}`), _type: 'page', slug, code: n },
    })
    const written = await store.write(Array.from({ length: 1200 }, (_, n) => page(n)))
    expect(written.ok).toBe(true)
    // 1,200 values of each of two fields, read 500 at a time.
    expect(lookups.length).toBe(6)
    const clash = await store.write([page(2000), page(2001, 's7')])
    expect(clash.ok).toBe(false)
    expect(clash.results.at(-1)).toMatchObject({ id: 'p2001', code: 'conflict' })
    await store.close()
  })
})

describe('sqliteStore', () => {
  it('needs a path or a database, and not both', () => {
    expect(() => sqliteStore()).toThrow(/path/)
    expect(() => sqliteStore({ path: 'a.db', database: new DatabaseSync(':memory:') as never })).toThrow(
      /not both/,
    )
    expect(() => sqliteStore({ path: ':memory:', tablePrefix: 'bad-name;' })).toThrow(/table prefix/)
  })

  it('declares what it does, and that it is for one writing process', () => {
    expect(sqliteStore({ path: ':memory:' }).capabilities).toEqual({
      query: true,
      transactions: true,
      drafts: true,
      history: true,
      search: true,
      watch: false,
      version: true,
      concurrentWriters: false,
      aggregate: true,
    })
  })

  it('keeps documents, history, references and the version in the file', async () => {
    const at = await file()
    const first = sqliteStore({ path: at })
    const written = await first.write([create('a', { title: 'Kept', author: { _ref: 'ada' } })], {
      actor: 'github:1',
      operation: 'documents.create',
    })
    const version = await first.version!()
    await first.close()

    const second = sqliteStore({ path: at })
    const [a] = await second.get(['a'])
    expect(a).toMatchObject({ title: 'Kept', _rev: (written.results[0] as { rev: string }).rev })
    expect(await second.version!()).toBe(version)
    expect((await second.referencing('ada')).map((found) => found._id)).toEqual(['a'])
    expect((await second.search!('kept', {})).hits.map((hit) => hit.id)).toEqual(['a'])
    const entries = []
    for await (const entry of second.history!('a')) entries.push(entry)
    expect(entries).toMatchObject([{ actor: 'github:1', operation: 'documents.create' }])
    await second.close()
  })

  it("thins a document's history as it grows, and keeps it all when told to", async () => {
    const revisions = async (options: Parameters<typeof sqliteStore>[0]) => {
      const store = sqliteStore({ path: ':memory:', ...options })
      await store.write([create('a', { n: 0 })])
      let last = ''
      for (let n = 1; n <= 70; n++) {
        const written = await store.write([{ op: 'replace', doc: doc('a', { n }), perspective: 'published' }])
        last = (written.results[0] as { rev: string }).rev
      }
      const entries = []
      for await (const entry of store.history!('a')) entries.push(entry)
      await store.close()
      return { entries, last }
    }
    // 71 writes in one hour: the newest are kept whole and the older ones go, a batch at a time.
    const thinned = await revisions({ history: { keep: 5 } })
    expect(thinned.entries.length).toBeLessThan(5 + 32 + 2)
    expect(thinned.entries[0]).toMatchObject({ rev: thinned.last, doc: { n: 70 } })
    // The default keeps the newest 100, so nothing has gone yet.
    expect((await revisions({})).entries).toHaveLength(71)
    expect((await revisions({ history: { keep: 5, thin: false } })).entries).toHaveLength(71)
  })

  it('thins across processes that each write only a few times', async () => {
    const at = await file()
    for (let n = 0; n < 80; n++) {
      const store = sqliteStore({ path: at, history: { keep: 5 } })
      await store.write([
        n === 0 ? create('a', { n }) : { op: 'replace', doc: doc('a', { n }), perspective: 'published' },
      ])
      await store.close()
    }
    const database = new DatabaseSync(at)
    const { n } = database.prepare('SELECT count(*) AS n FROM vandra_history').get() as { n: number }
    database.close()
    expect(n).toBeLessThan(5 + 32 + 2)
  })

  it('drops the history of documents deleted more than 30 days ago, once a day', async () => {
    const at = await file()
    const remove = (id: string) => ({ op: 'delete', id, perspective: 'published' }) as const
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
    const first = sqliteStore({ path: at })
    await first.write([create('long-gone'), create('just-gone'), create('kept'), create('draft-only')])
    await first.write([{ op: 'create', doc: doc('draft-only'), perspective: 'draft' }])
    await first.write([remove('long-gone'), remove('just-gone'), remove('draft-only')])
    await first.close()
    const database = new DatabaseSync(at)
    database.prepare("UPDATE vandra_history SET time = ? WHERE id <> 'just-gone'").run(old)
    const ids = () =>
      database
        .prepare('SELECT DISTINCT id FROM vandra_history ORDER BY id')
        .all()
        .map((row) => row.id)
    const later = async (n: number, options = {}) => {
      const store = sqliteStore({ path: at, ...options })
      await store.write([create(`later-${n}`)], { history: false })
      await store.close()
    }
    // The first store swept today already.
    await later(1)
    expect(ids()).toEqual(['draft-only', 'just-gone', 'kept', 'long-gone'])
    database.prepare("UPDATE vandra_meta SET value = ? WHERE key = 'swept'").run(old)
    await later(2, { history: { thin: false } })
    expect(ids()).toEqual(['draft-only', 'just-gone', 'kept', 'long-gone'])
    await later(3)
    expect(ids()).toEqual(['draft-only', 'just-gone', 'kept'])
    database.close()
  })

  it('lets two stores on one file take turns, as two processes would', async () => {
    const at = await file()
    const one = sqliteStore({ path: at })
    const two = sqliteStore({ path: at })
    const results = await Promise.all([
      ...Array.from({ length: 10 }, (_, n) => one.write([create(`one-${n}`), create('same')])),
      ...Array.from({ length: 10 }, (_, n) => two.write([create(`two-${n}`), create('same')])),
    ])
    // Exactly one write created "same". The rest failed whole, leaving nothing behind.
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    const ids = []
    for await (const found of two.list(null)) ids.push(found._id)
    expect(ids).toHaveLength(2)
    expect(ids).toContain('same')
    await one.close()
    await two.close()
  })

  it('shows no half-finished write to a read made in the middle of it', async () => {
    const store = sqliteStore({ path: ':memory:' })
    await store.write([create('seen')])
    const writing = store.write([create('a'), create('b'), create('seen')])
    const during = await store.get(['a', 'b'])
    expect((await writing).ok).toBe(false)
    expect(during).toEqual([null, null])
    await store.close()
  })

  it('uses a database it is handed, with its own table prefix, and leaves it open', async () => {
    const database = new DatabaseSync(':memory:')
    const store = sqliteStore({ database: database as unknown as SyncDatabase, tablePrefix: 'cms_' })
    await store.write([create('a')])
    await store.close()
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cms_%' ORDER BY name")
      .all()
      .map((row) => row.name)
    expect(tables).toEqual(expect.arrayContaining(['cms_documents', 'cms_history', 'cms_meta', 'cms_refs']))
    expect(database.prepare('SELECT COUNT(*) AS n FROM cms_documents').get()).toMatchObject({ n: 1 })
    database.close()
  })

  it('refuses tables written by a newer layout, and can be told not to create any', async () => {
    const database = new DatabaseSync(':memory:')
    const shared = database as unknown as SyncDatabase
    await expect(sqliteStore({ database: shared, createTables: false }).get(['a'])).rejects.toThrow()
    const store = sqliteStore({ database: shared })
    await store.ready()
    expect(await sqliteStore({ database: shared, createTables: false }).get(['a'])).toEqual([null])
    database.exec("UPDATE vandra_meta SET value = '99' WHERE key = 'layout'")
    await expect(sqliteStore({ database: shared }).get(['a'])).rejects.toThrow(/newer version/)
    database.close()
  })

  it('answers Unsupported without a schema for a filter on content, and still runs what it can', async () => {
    const store = sqliteStore({ path: ':memory:' })
    await store.write([create('a', { title: 'A' }), create('b', { title: 'B' })])
    expect(typeof (await store.query!({ from: 'post', where: { title: 'A' } }))).toBe('symbol')
    const byId = await store.query!({ from: 'post', where: { _id: { in: ['b', 'z'] } }, count: true })
    expect(byId).toMatchObject({ documents: [{ _id: 'b' }], count: 1 })
    await store.close()
  })
})
