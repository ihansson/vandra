/**
 * A document's life through core, on a real store: drafts, publishing, a
 * query the store runs, the delete guard, history and restore. Both SQL
 * stores run it.
 */
import { type Actor, createCore, type DocumentStore, Unsupported, type VandraError } from '@vandracms/core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { schema } from './equivalence.js'

const editor: Actor = { id: 'test:editor', kind: 'person', name: 'Ed', claims: {} }

export function runLifecycle(options: { name: string; create(): Promise<DocumentStore> }): void {
  describe(`through core: ${options.name}`, { timeout: 60_000 }, () => {
    let store: DocumentStore
    let call: (name: string, input: unknown) => Promise<any>
    const asked = { referencing: 0, unsupported: 0, queries: 0 }

    beforeAll(async () => {
      store = await options.create()
      const referencing = store.referencing!.bind(store)
      store.referencing = (id, opts) => {
        asked.referencing++
        return referencing(id, opts)
      }
      const query = store.query!.bind(store)
      store.query = async (q) => {
        asked.queries++
        const answer = await query(q)
        if (answer === Unsupported) asked.unsupported++
        return answer
      }
      const core = createCore({ schema, store })
      call = (name, input) => (core.call as any)(name, input, { actor: editor })
    })
    afterAll(() => store?.close?.())

    it('drafts, publishes, queries, guards a delete and restores', async () => {
      await call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada', age: 36 } })
      const created = await call('documents.create', {
        type: 'article',
        id: 'hello',
        document: { title: 'Hello', slug: 'hello', rating: 4, author: { _ref: 'ada' }, tags: ['news'] },
      })
      expect(created.document._rev).toMatch(/^[0-9a-f]{16}$/)

      // Nothing is published yet, and the draft perspective shows both.
      const live = { from: 'article', where: { tags: { contains: 'news' } } }
      expect((await call('documents.query', live)).items).toEqual([])
      const drafts = await call('documents.query', { ...live, perspective: 'draft', count: true })
      expect(drafts.items.map((row: any) => [row._id, row._status])).toEqual([['hello', 'draft']])
      expect(drafts.count).toBe(1)

      await call('documents.publish', { documents: [{ id: 'ada' }, { id: 'hello' }] })
      const patched = await call('documents.patch', {
        id: 'hello',
        ifRev: (await call('documents.get', { id: 'hello' })).document._rev,
        patch: [{ set: { path: ['title'], value: 'Hello again' } }],
      })
      expect(patched.document.title).toBe('Hello again')
      const titles = async (perspective: string) =>
        (
          await call('documents.query', {
            from: 'article',
            where: { author: 'ada', rating: { gte: 4 } },
            select: { title: true, author: { name: true } },
            perspective,
          })
        ).items
      expect(await titles('published')).toEqual([{ title: 'Hello', author: { name: 'Ada' } }])
      expect(await titles('draft')).toEqual([
        { title: 'Hello again', author: { name: 'Ada' }, _status: 'draft' },
      ])

      // The delete guard asks the store's reference table, not a list of every document.
      asked.referencing = 0
      const refused: VandraError = await call('documents.delete', { id: 'ada' }).then(
        () => {
          throw new Error('The delete went through.')
        },
        (error) => error,
      )
      expect(refused.code).toBe('conflict')
      expect(asked.referencing).toBeGreaterThan(0)
      expect((await call('documents.usedBy', { id: 'ada' })).items).toEqual([
        { _id: 'hello', _type: 'article', _status: 'draft', _locale: 'en', title: 'Hello again' },
      ])

      const history = await call('documents.history', { id: 'hello', content: true })
      expect(history.entries.map((entry: any) => entry.operation)).toEqual([
        'documents.patch',
        // Publishing writes the published copy and removes the draft: two entries.
        'documents.publish',
        'documents.publish',
        'documents.create',
      ])
      expect(history.entries[0].actor).toBe(editor.id)
      expect(history.entries[0].patch).toEqual([{ set: { path: ['title'], value: 'Hello again' } }])
      const first = history.entries.at(-1)
      expect(first.document.title).toBe('Hello')
      const restored = await call('documents.restore', { id: 'hello', rev: first.rev })
      expect(restored.document.title).toBe('Hello')

      await call('documents.delete', { id: 'hello' })
      await call('documents.delete', { id: 'ada' })
      expect((await call('documents.get', { id: 'ada', perspective: 'draft' })).document).toBeNull()
      expect(asked.queries).toBeGreaterThan(0)
      expect(asked.unsupported).toBe(0)
    })

    it('restores a deleted document for 30 days, and then forgets it', async () => {
      const person = (id: string) =>
        call('documents.create', { type: 'person', id, document: { name: id, age: 1 } })
      const revisions = async () => (await call('documents.history', { id: 'gone' })).entries.length
      const days = (n: number) => vi.setSystemTime(Date.now() + n * 86_400_000)
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        await person('gone')
        await person('stays')
        await call('documents.delete', { id: 'gone' })
        days(29)
        await person('day-29')
        expect(await revisions()).toBe(2)
        days(2)
        await person('day-31')
        await expect(revisions()).rejects.toMatchObject({ code: 'not_found' })
        expect((await call('documents.history', { id: 'stays' })).entries).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })
}
