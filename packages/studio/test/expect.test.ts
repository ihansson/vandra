import { createCore, defineSchema, defineType, f, type PatchStep } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { createApi, createCoreAdapter, DocumentSession } from '../src/index.js'
import { expectFrom, prefixSteps } from '../src/model.js'
import { fromEditorPatches } from '../src/richtext/patches.js'

describe('what a step expects comes from the saved document', () => {
  const doc = {
    title: 'Old',
    body: [
      { _key: 'a', _type: 'note', text: 'One', stamp: 'from the server' },
      { _key: 'b', _type: 'note', text: 'Two' },
    ],
  }

  it('rewrites set, unset and remove, and follows the steps before each one', () => {
    const steps: PatchStep[] = [
      { set: { path: ['title'], value: 'New', expect: 'Stale' } },
      { set: { path: ['body', { _key: 'a' }, 'text'], value: 'Uno', expect: 'One' } },
      { remove: { path: ['body'], key: 'a', expect: { _key: 'a', _type: 'note', text: 'Uno' } } },
      { unset: { path: ['title'], expect: 'Stale' } },
      { set: { path: ['summary'], value: 'S', expect: 'gone' } },
    ]
    expect(expectFrom(doc, steps)).toEqual([
      { set: { path: ['title'], value: 'New', expect: 'Old' } },
      { set: { path: ['body', { _key: 'a' }, 'text'], value: 'Uno', expect: 'One' } },
      {
        remove: {
          path: ['body'],
          key: 'a',
          expect: { _key: 'a', _type: 'note', text: 'Uno', stamp: 'from the server' },
        },
      },
      { unset: { path: ['title'], expect: 'New' } },
      { set: { path: ['summary'], value: 'S', expect: null } },
    ])
  })

  it('keeps what the input saw for an item the document never had', () => {
    const step: PatchStep = { remove: { path: ['body'], key: 'zz', expect: { _key: 'zz' } } }
    expect(expectFrom(doc, [step])).toEqual([step])
  })
})

describe('removing a custom block whose default the server computed', () => {
  const schema = defineSchema({
    types: [
      defineType({
        name: 'post',
        fields: {
          title: f.string(),
          body: f.richText({
            blocks: {
              note: f.object({ text: f.string(), stamp: f.string().default(() => 'from the server') }),
            },
          }),
        },
      }),
    ],
  })

  async function scene() {
    const core = createCore({ schema, store: memoryStore() })
    const api = createApi(createCoreAdapter(core))
    await api['documents.create']({ type: 'post', id: 'p', document: { title: 'Post' } })
    const session = new DocumentSession({ api, id: 'p', drafts: true, debounceMs: 5 })
    await session.load()
    // The editor inserts a block and keeps its own copy, which has no stamp.
    const block = { _key: 'n1', _type: 'note', text: 'Hi' }
    const body = ['body'] as const
    session.change(
      prefixSteps(
        [...body],
        fromEditorPatches(undefined, [
          { type: 'setIfMissing', path: [], value: [] },
          { type: 'insert', path: [0], position: 'before', items: [block] },
        ]),
      ),
    )
    await session.flush()
    const stored = (await api['documents.get']({ id: 'p', perspective: 'draft' })).document
    expect(((stored?.body ?? []) as unknown[])[0]).toMatchObject({ stamp: 'from the server' })
    // Someone else saves, so the session's revision is behind and `expect` is looked at.
    await api['documents.patch']({ id: 'p', patch: [{ set: { path: ['title'], value: 'Theirs' } }] })
    const removal = prefixSteps(
      [...body],
      fromEditorPatches([block], [{ type: 'unset', path: [{ _key: 'n1' }] }]),
    )
    return { api, session, removal }
  }

  it('conflicts when the step carries the editor’s own copy', async () => {
    const { session, removal } = await scene()
    session.change(removal)
    await session.flush()
    expect(session.getState().error?.code).toBe('conflict')
  })

  it('goes through when the step expects the saved copy', async () => {
    const { api, session, removal } = await scene()
    session.change(expectFrom(session.getState().doc ?? {}, removal))
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'saved' })
    expect(session.getState().error).toBeUndefined()
    const stored = (await api['documents.get']({ id: 'p', perspective: 'draft' })).document
    expect(stored?.body ?? []).toEqual([])
    expect(stored?.title).toBe('Theirs')
  })
})
