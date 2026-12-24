/**
 * The operations layer of core, run end to end on the memory store: the
 * draft and publish lifecycle, with queries staying current after each write.
 */
import { type Actor, createCore, defineSchema, defineType, f } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { memoryStore } from '../src/index.js'

const schema = defineSchema({
  types: [
    defineType({ name: 'person', fields: { name: f.string().required() } }),
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        slug: f.string().required().unique(),
        author: f.reference('person').required(),
      },
    }),
  ],
})
const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

for (const transactions of [true, false])
  describe(`operations on the memory store${transactions ? '' : ' without transactions'}`, () => {
    it('drafts, publishes, queries and unpublishes', async () => {
      const store = memoryStore({ capabilities: { transactions } })
      const core = createCore({ schema, store })
      const call = ((name: string, input: unknown) =>
        core.call(name, input, { actor: editor })) as typeof core.call
      const titles = async (perspective: 'published' | 'draft') =>
        (await call('documents.query', { from: 'post', select: { title: true }, perspective })).items

      await call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada' } })
      const made = await call('documents.create', {
        type: 'post',
        id: 'hello',
        document: { title: 'Hello', slug: 'hello', author: { _ref: 'ada' } },
      })
      expect(made.incomplete).toBe(true)
      expect(made.issues).toMatchObject([{ rule: 'reference_unpublished' }])
      expect(await titles('published')).toEqual([])
      expect(await titles('draft')).toEqual([{ title: 'Hello', _status: 'draft', _incomplete: true }])
      // Anonymous callers read published content only.
      await expect(
        core.call('documents.query', { from: 'post', perspective: 'draft' }),
      ).rejects.toMatchObject({
        code: 'unauthenticated',
      })

      await call('documents.publish', { documents: [{ id: 'hello' }, { id: 'ada' }] })
      expect(await core.call('documents.query', { from: 'post', select: { title: true } })).toEqual({
        items: [{ title: 'Hello' }],
      })

      const patched = await call('documents.patch', {
        id: 'hello',
        ifRev: (await call('documents.get', { id: 'hello' })).document!._rev,
        patch: [{ set: { path: ['title'], value: 'Hello again', expect: 'Hello' } }],
      })
      expect(patched.document._baseRev).toBe(
        store.snapshot().published.find((doc) => doc._id === 'hello')!._rev,
      )
      expect(await titles('published')).toEqual([{ title: 'Hello' }])
      expect(await titles('draft')).toEqual([{ title: 'Hello again', _status: 'draft' }])

      const dupe = await call('documents.create', {
        type: 'post',
        document: { title: 'Dupe', slug: 'hello', author: { _ref: 'ada' } },
      })
      expect(dupe.issues).toMatchObject([{ rule: 'unique' }])

      await call('documents.publish', { documents: [{ id: 'hello' }] })
      await call('documents.unpublish', { id: 'hello' })
      expect(await titles('published')).toEqual([])
      const history = await call('documents.history', { id: 'hello' })
      expect(history.entries[0]).toMatchObject({ operation: 'documents.unpublish', actor: 'test:editor' })
      await core.close()
    })
  })
