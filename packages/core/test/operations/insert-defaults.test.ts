import { describe, expect, it } from 'vitest'
import {
  createCore,
  defineSchema,
  defineType,
  f,
  type PatchStep,
  type StoredDocument,
} from '../../src/index.js'
import { doc, editor } from './helpers.js'
import { testStore } from './store.js'

/** A page whose blocks, list items and custom rich text blocks declare defaults. */
const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'page',
      fields: {
        title: f.string().required(),
        blocks: f.array(
          f.union({
            banner: f.object({
              text: f.string(),
              tone: f.enum(['info', 'warning']).default('info'),
              since: f.datetime().default(() => new Date('2026-03-04T05:06:07Z')),
              link: f.object({ label: f.string().default('Read more'), href: f.string() }),
            }),
            quote: f.object({ text: f.string() }),
          }),
        ),
        faqs: f.array(f.object({ question: f.string(), open: f.boolean().default(false) })),
        body: f.richText({
          blocks: { callout: f.object({ text: f.string(), tone: f.string().default('note') }) },
        }),
      },
    }),
  ],
})

function setup() {
  const store = testStore({
    documents: [
      doc('home', 'page', {
        title: 'Home',
        blocks: [{ _key: 'q1', _type: 'quote', text: 'First.' }],
      }),
    ],
  })
  const core = createCore({ schema, store, now: () => '2026-06-01T12:00:00.000Z' })
  const patch = async (steps: PatchStep[], more: Record<string, unknown> = {}) =>
    (await core.call('documents.patch' as never, { id: 'home', patch: steps, ...more } as never, {
      actor: editor,
    })) as { document: StoredDocument; changed: boolean }
  return { core, store, patch }
}

describe('defaults on inserted items', () => {
  it('fills the defaults of an inserted block, list item and custom rich text block', async () => {
    const { patch } = setup()
    const { document } = await patch([
      {
        insert: {
          path: ['blocks'],
          value: { _key: 'b1', _type: 'banner', text: 'Hi', link: { href: '/x' } },
        },
      },
      { insert: { path: ['blocks'], value: { _key: 'q2', _type: 'quote', text: 'Second.' } } },
      { insert: { path: ['faqs'], value: { _key: 'f1', question: 'Why?' } } },
      { insert: { path: ['body'], value: { _key: 'c1', _type: 'callout', text: 'Careful.' } } },
    ])
    expect(document.blocks).toEqual([
      { _key: 'q1', _type: 'quote', text: 'First.' },
      {
        _key: 'b1',
        _type: 'banner',
        text: 'Hi',
        tone: 'info',
        since: '2026-03-04T05:06:07.000Z',
        link: { href: '/x', label: 'Read more' },
      },
      { _key: 'q2', _type: 'quote', text: 'Second.' },
    ])
    expect(document.faqs).toEqual([{ _key: 'f1', question: 'Why?', open: false }])
    expect(document.body).toEqual([{ _key: 'c1', _type: 'callout', text: 'Careful.', tone: 'note' }])
  })

  it('keeps the values the writer gave, and leaves set steps alone', async () => {
    const { patch } = setup()
    const { document } = await patch([
      { insert: { path: ['blocks'], value: { _key: 'b1', _type: 'banner', tone: 'warning' } } },
      { set: { path: ['blocks', { _key: 'q1' }], value: { _type: 'banner', text: 'Replaced' } } },
    ])
    expect(document.blocks).toMatchObject([
      { _key: 'q1', _type: 'banner', text: 'Replaced' },
      { _key: 'b1', tone: 'warning' },
    ])
    expect((document.blocks as Array<Record<string, unknown>>)[0]).not.toHaveProperty('tone')
  })

  it('sending the same insert again is done, not a duplicate', async () => {
    const { patch, store } = setup()
    const steps: PatchStep[] = [{ insert: { path: ['faqs'], value: { _key: 'f1', question: 'Why?' } } }]
    await patch(steps, { ifRev: 'rev-home' })
    const writes = store.writes
    const again = await patch(steps, { ifRev: 'rev-home' })
    expect(again.changed).toBe(false)
    expect(store.writes).toBe(writes)
  })

  it('a later step in the same patch can set a field inside the inserted item', async () => {
    const { patch } = setup()
    const { document } = await patch([
      { insert: { path: ['blocks'], value: { _key: 'b1', _type: 'banner' } } },
      { set: { path: ['blocks', { _key: 'b1' }, 'tone'], value: 'warning', expect: 'info' } },
    ])
    expect((document.blocks as unknown[])[1]).toMatchObject({
      tone: 'warning',
      since: '2026-03-04T05:06:07.000Z',
    })
  })
})
