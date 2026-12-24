/**
 * The uniqueness guard both SQL stores run inside a write: core checks
 * `.unique()` before writing, so two servers on one database could otherwise
 * each find a value free and both publish it.
 */
import { type DocumentStore, defineSchema, defineType, f, type StoredDocument } from '@vandracms/core'
import { describe, expect, it } from 'vitest'

const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({ name: 'person', fields: { name: f.string() } }),
    defineType({
      name: 'speaker',
      fields: {
        slug: f.string().unique(),
        code: f.number().unique(),
        page: f.string().unique({ scope: ['site'] }),
        site: f.string(),
        owner: f.reference('person').unique(),
      },
    }),
    defineType({ name: 'news', localized: true, fields: { slug: f.string().unique() } }),
  ],
})

const doc = (id: string, type: string, fields: Record<string, unknown>): StoredDocument => ({
  _id: id,
  _type: type,
  _rev: '',
  _createdAt: '2026-12-17T09:00:00.000Z',
  _updatedAt: '2026-12-17T09:00:00.000Z',
  _updatedBy: 'test:1',
  ...fields,
})

export function runUniqueGuard(options: { name: string; create(): Promise<DocumentStore> }): void {
  describe(`unique values inside the write: ${options.name}`, { timeout: 60_000 }, () => {
    async function bound() {
      const store = await options.create()
      store.bind?.({ schema })
      return store
    }
    const put = (store: DocumentStore, d: StoredDocument, perspective: 'published' | 'draft' = 'published') =>
      store.write([{ op: 'create', doc: d, perspective }])

    it('refuses a second published copy of a unique value, and allows drafts, scopes and the same document', async () => {
      const store = await bound()
      expect((await put(store, doc('a', 'speaker', { slug: 'ada', code: 7 }))).ok).toBe(true)

      const clash = await put(store, doc('b', 'speaker', { slug: 'ada' }))
      expect(clash.ok).toBe(false)
      expect(clash.results.at(-1)).toMatchObject({ id: 'b', code: 'conflict' })
      expect(clash.results.at(-1)).toMatchObject({ message: expect.stringMatching(/slug/) })
      expect(await store.get(['b'])).toEqual([null])

      expect((await put(store, doc('c', 'speaker', { code: 7 }))).ok).toBe(false)
      // The string "7" is not the number 7.
      expect((await put(store, doc('d', 'speaker', { slug: '7' }))).ok).toBe(true)
      // Drafts may share a value; publishing is what checks.
      expect((await put(store, doc('b', 'speaker', { slug: 'ada' }), 'draft')).ok).toBe(true)
      // Replacing the copy that holds the value keeps it.
      const [a] = await store.get(['a'])
      const again = await store.write([
        { op: 'replace', doc: { ...a!, slug: 'ada', code: 7 }, perspective: 'published', ifRev: a!._rev },
      ])
      expect(again.ok).toBe(true)
      await store.close?.()
    })

    it('checks the batch as a whole, so one write can move a value between documents', async () => {
      const store = await bound()
      expect((await put(store, doc('a', 'speaker', { slug: 'x' }))).ok).toBe(true)
      expect((await put(store, doc('b', 'speaker', { slug: 'y' }))).ok).toBe(true)
      // b takes a's slug before a lets go of it, as an import that overwrites may write them.
      const moved = await store.write([
        { op: 'replace', doc: doc('b', 'speaker', { slug: 'x' }), perspective: 'published' },
        { op: 'replace', doc: doc('a', 'speaker', { slug: 'z' }), perspective: 'published' },
      ])
      expect(moved.ok).toBe(true)
      // A value freed by a delete in the same write can be taken.
      const reused = await store.write([
        { op: 'create', doc: doc('c', 'speaker', { slug: 'x' }), perspective: 'published' },
        { op: 'delete', id: 'b', perspective: 'published' },
      ])
      expect(reused.ok).toBe(true)
      // Two copies of one value in one write: the later is refused, and nothing is written.
      const twice = await store.write([
        { op: 'create', doc: doc('d', 'speaker', { slug: 'w' }), perspective: 'published' },
        { op: 'create', doc: doc('e', 'speaker', { slug: 'w' }), perspective: 'published' },
        { op: 'create', doc: doc('f', 'speaker', { slug: 'v' }), perspective: 'published' },
      ])
      expect(twice.ok).toBe(false)
      expect(twice.results).toHaveLength(2)
      expect(twice.results.at(-1)).toMatchObject({ id: 'e', code: 'conflict' })
      expect(twice.results.at(-1)).toMatchObject({
        message: expect.stringMatching(/"d".*slug.*vandra check/),
      })
      expect(await store.get(['d', 'e', 'f'])).toEqual([null, null, null])
      await store.close?.()
    })

    it('compares within a scope, by reference id, and per locale', async () => {
      const store = await bound()
      expect((await put(store, doc('p1', 'speaker', { page: 'about', site: 'one' }))).ok).toBe(true)
      expect((await put(store, doc('p2', 'speaker', { page: 'about', site: 'two' }))).ok).toBe(true)
      expect((await put(store, doc('p3', 'speaker', { page: 'about', site: 'one' }))).ok).toBe(false)
      expect((await put(store, doc('p4', 'speaker', { page: 'about' }))).ok).toBe(true)
      expect((await put(store, doc('p5', 'speaker', { page: 'about' }))).ok).toBe(false)

      expect((await put(store, doc('o1', 'speaker', { owner: { _ref: 'ada' } }))).ok).toBe(true)
      expect((await put(store, doc('o2', 'speaker', { owner: { _ref: 'ben' } }))).ok).toBe(true)
      expect((await put(store, doc('o3', 'speaker', { owner: { _ref: 'ada' } }))).ok).toBe(false)

      expect((await put(store, doc('n1', 'news', { _locale: 'en', slug: 'hello' }))).ok).toBe(true)
      expect((await put(store, doc('n2', 'news', { _locale: 'de', slug: 'hello' }))).ok).toBe(true)
      expect((await put(store, doc('n3', 'news', { _locale: 'de', slug: 'hello' }))).ok).toBe(false)
      await store.close?.()
    })

    it('lets exactly one of many writers racing for one value publish it', async () => {
      const store = await bound()
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, n) => put(store, doc(`r${n}`, 'speaker', { slug: 'race' }))),
      )
      expect(results.filter((result) => result.ok)).toHaveLength(1)
      await store.close?.()
    })
  })
}
