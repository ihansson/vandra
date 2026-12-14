import { describe, expect, it } from 'vitest'
import { collectReferences, type PortableText, type StoredDocument } from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { ada, doc, failure, hello, setup } from './helpers.js'

const text = (_key: string, value: string, extra: Record<string, unknown> = {}) => ({
  _type: 'block' as const,
  _key,
  style: 'normal',
  markDefs: [],
  children: [{ _type: 'span' as const, _key: 's1', text: value, marks: [] }],
  ...extra,
})

const body: PortableText = [
  text('k1', 'Pricing', { style: 'h2' }),
  {
    _type: 'block',
    _key: 'k2',
    style: 'normal',
    children: [
      { _type: 'span', _key: 's1', text: 'See ', marks: [] },
      { _type: 'span', _key: 's2', text: 'the home page', marks: ['m1'] },
      { _type: 'span', _key: 's3', text: ' first.', marks: [] },
    ],
    markDefs: [{ _type: 'internalLink', _key: 'm1', target: { _ref: 'home' } }],
  },
  { _type: 'callToAction', _key: 'k3', label: 'Start now', page: { _ref: 'home' } },
  text('k4', 'Questions? Write to us.'),
]

const home = doc('home', 'page', { title: { en: 'Home' }, slug: 'home', featuredPost: { _ref: 'hello' } })
const article = doc('article', 'post', {
  ...hello,
  _id: 'article',
  _translationKey: 'article',
  slug: 'article',
  body,
})

const world = (extra: Parameters<typeof setup>[0] = {}) =>
  setup({ documents: [ada, hello, home, article], ...extra })

const bodyOf = (document: StoredDocument) => document.body as PortableText

describe('reading rich text as Markdown', () => {
  it('documents.get returns each rich text field as a Markdown string', async () => {
    const { ed } = world()
    const { document } = await ed.call('documents.get', { id: 'article', richText: 'markdown' })
    expect(typeof document?.body).toBe('string')
    expect(document?.body).toContain('## Pricing')
    expect(document?.body).toContain(`[the home page](annotation:internalLink '{"target":{"_ref":"home"}}')`)
    expect(document?.body).toContain('"_type": "callToAction"')
    expect(document?.title).toBe('Hello, world')
    // Without the option nothing changes.
    expect((await ed.call('documents.get', { id: 'article' })).document?.body).toEqual(body)
  })

  it('documents.query returns selected rich text as Markdown, as stored', async () => {
    const { ed } = world()
    const result = await ed.call('documents.query', {
      from: 'post',
      where: { _id: 'article' },
      select: { title: true, body: { callToAction: { page: { slug: true } } } },
      richText: 'markdown',
    })
    const [row] = result.items as Array<{ title: string; body: string }>
    expect(row?.title).toBe('Hello, world')
    expect(row?.body).toContain('## Pricing')
    // References inside stay references, so the Markdown can be written back.
    expect(row?.body).toContain('"_ref": "home"')
  })

  it('rejects any other value', async () => {
    const { ed } = world()
    expect(
      (await failure(ed.call('documents.query', { from: 'post', richText: 'html' } as never))).code,
    ).toBe('invalid_query')
    expect((await failure(ed.call('documents.get', { id: 'article', richText: 'html' } as never))).code).toBe(
      'validation',
    )
  })
})

describe('creating with Markdown', () => {
  const markdown = [
    '## Welcome',
    '',
    `Start at [home](annotation:internalLink '{"target":{"_ref":"home"}}') or [elsewhere](https://example.com).`,
    '',
    '```json:object',
    '{ "_type": "callToAction", "label": "Go", "page": { "_ref": "home" } }',
    '```',
  ].join('\n')

  it('parses Markdown given for a rich text field and tracks the references inside it', async () => {
    const { ed } = world()
    const created = await ed.call('documents.create', {
      type: 'post',
      id: 'fresh',
      document: { title: 'Fresh', slug: 'fresh', author: { _ref: 'ada' }, body: markdown },
      richText: 'markdown',
    })
    // The result comes back in the format the call asked for.
    expect(created.document.body).toContain('## Welcome')
    const stored = (await ed.call('documents.get', { id: 'fresh', perspective: 'draft' })).document!
    const blocks = bodyOf(stored)
    expect(blocks.map((b) => b._type)).toEqual(['block', 'block', 'callToAction'])
    expect(blocks.every((b) => typeof b._key === 'string' && b._key.length > 0)).toBe(true)
    expect(collectReferences(schema, stored).map((ref) => ref.id)).toEqual(['ada', 'home', 'home'])
    // The reference inside the Markdown protects its target.
    await ed.call('documents.publish', { documents: [{ id: 'fresh' }] })
    expect((await failure(ed.call('documents.delete', { id: 'home' }))).details).toMatchObject({
      referrers: expect.arrayContaining([expect.objectContaining({ id: 'fresh' })]),
    })
  })

  it('rejects a reference inside Markdown that points at nothing', async () => {
    const { ed } = world()
    const error = await failure(
      ed.call('documents.create', {
        type: 'post',
        document: {
          title: 'Bad',
          slug: 'bad',
          author: { _ref: 'ada' },
          body: markdown.replaceAll('home', 'nowhere'),
        },
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('validation')
    expect(JSON.stringify(error.toJSON())).toContain('nowhere')
  })

  it('rejects Markdown the field cannot hold, with the path and the reason', async () => {
    const { ed } = world()
    const error = await failure(
      ed.call('documents.create', {
        type: 'post',
        document: { title: 'Bad', slug: 'bad', body: '#### Too deep' },
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('validation')
    expect(error.path).toEqual(['body'])
    expect(error.details).toMatchObject({ rule: 'markdown', problems: [{ kind: 'markdown', line: 1 }] })
  })

  it('still accepts Portable Text, and a string without the option stays a type error', async () => {
    const { ed } = world()
    const asBlocks = await ed.call('documents.create', {
      type: 'post',
      document: { title: 'Blocks', slug: 'blocks', body: [text('a', 'Hi')] },
      richText: 'markdown',
    })
    expect(asBlocks.document.body).toBe('Hi')
    const error = await failure(
      ed.call('documents.create', { type: 'post', document: { title: 'S', slug: 's', body: 'Hi' } }),
    )
    expect(error.code).toBe('validation')
  })

  it('documents.validate checks a Markdown document without writing', async () => {
    const { ed, store } = world()
    const result = await ed.call('documents.validate', {
      document: { type: 'post', document: { title: 'V', slug: 'v', body: 'Fine.' } },
      richText: 'markdown',
    })
    expect(result.ok).toBe(true)
    expect(store.writes).toBe(0)
  })
})

describe('patching with Markdown', () => {
  const read = async (ed: ReturnType<typeof world>['ed']) => {
    const { document } = await ed.call('documents.get', {
      id: 'article',
      perspective: 'draft',
      richText: 'markdown',
    })
    return { markdown: document!.body as string, rev: document!._rev }
  }
  const stored = async (ed: ReturnType<typeof world>['ed']) =>
    bodyOf((await ed.call('documents.get', { id: 'article', perspective: 'draft' })).document!)

  it('read, change one sentence, write back: one block changes and every key survives', async () => {
    const { ed, store } = world()
    const { markdown, rev } = await read(ed)
    const result = await ed.call('documents.patch', {
      id: 'article',
      ifRev: rev,
      patch: [{ set: { path: ['body'], value: markdown.replace('Write to us.', 'Call us.') } }],
      richText: 'markdown',
    })
    expect(result.changed).toBe(true)
    expect(result.document.body).toContain('Questions? Call us.')
    const now = await stored(ed)
    expect(now.slice(0, 3)).toEqual(body.slice(0, 3))
    expect(now[3]).toEqual(text('k4', 'Questions? Call us.'))
    // History records the block step, not a rewrite of the field.
    const entries = []
    for await (const entry of store.history!('article')) entries.push(entry)
    expect(entries[0]?.patch).toEqual([
      { set: { path: ['body', { _key: 'k4' }], value: now[3], expect: body[3] } },
    ])
  })

  it('writing back unchanged Markdown changes nothing', async () => {
    const { ed, store } = world()
    const { markdown, rev } = await read(ed)
    const result = await ed.call('documents.patch', {
      id: 'article',
      ifRev: rev,
      patch: [{ set: { path: ['body'], value: markdown } }],
      richText: 'markdown',
    })
    expect(result.changed).toBe(false)
    expect(store.writes).toBe(0)
  })

  it('refuses a whole field as Markdown over stored blocks when no ifRev says which copy was read', async () => {
    const { ed, store } = world()
    const { markdown } = await read(ed)
    // Someone fixes the heading after the agent read the article.
    await ed.call('documents.patch', {
      id: 'article',
      patch: [{ set: { path: ['body', { _key: 'k1' }], value: '## Prices' } }],
      richText: 'markdown',
    })
    const writes = store.writes
    for (const name of ['documents.patch', 'documents.validate'] as const) {
      const steps = [{ set: { path: ['body'], value: markdown.replace('Write to us.', 'Call us.') } }]
      const error = await failure(
        name === 'documents.patch'
          ? ed.call(name, { id: 'article', patch: steps, richText: 'markdown' })
          : ed.call(name, { patch: { id: 'article', patch: steps }, richText: 'markdown' }),
      )
      expect(error.code).toBe('validation')
      expect(error.path).toEqual(['body'])
      expect(error.details).toMatchObject({ rule: 'markdown', reason: 'markdown_needs_ifRev' })
    }
    expect(store.writes).toBe(writes)
    // The stale heading was not put back.
    expect((await stored(ed))[0]).toEqual(text('k1', 'Prices', { style: 'h2' }))
  })

  it("removing a block through Markdown does not take someone else's edit to it along", async () => {
    const { ed } = world()
    // A first write, so that the store's history holds the copy the writer reads next.
    await ed.call('documents.patch', { id: 'article', patch: [{ set: { path: ['rating'], value: 4 } }] })
    const { markdown, rev } = await read(ed)
    await ed.call('documents.patch', {
      id: 'article',
      patch: [{ set: { path: ['body', { _key: 'k4' }], value: 'Questions? Call us.' } }],
      richText: 'markdown',
    })
    const error = await failure(
      ed.call('documents.patch', {
        id: 'article',
        ifRev: rev,
        patch: [{ set: { path: ['body'], value: markdown.replace('Questions? Write to us.', '') } }],
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('conflict')
    expect(error.details).toMatchObject({
      conflicts: [{ path: ['body', { _key: 'k4' }], reason: 'changed' }],
    })
    expect((await stored(ed))[3]).toEqual(text('k4', 'Questions? Call us.'))
  })

  it('merges with an edit someone else made to another block in the meantime', async () => {
    const { ed } = world()
    const { markdown } = await read(ed)
    // The agent read the published copy. Someone then starts a draft and edits the heading.
    const first = await ed.call('documents.patch', {
      id: 'article',
      patch: [
        { set: { path: ['body', { _key: 'k1' }, 'children', { _key: 's1' }, 'text'], value: 'Prices' } },
      ],
    })
    const second = await ed.call('documents.patch', {
      id: 'article',
      ifRev: first.document._rev,
      patch: [{ set: { path: ['body', { _key: 'k1' }, 'style'], value: 'h3' } }],
    })
    expect(second.document._rev).not.toBe(first.document._rev)
    // The agent now writes its Markdown, made from the copy at `first`.
    const agent = await ed.call('documents.patch', {
      id: 'article',
      ifRev: first.document._rev,
      patch: [
        {
          set: {
            path: ['body'],
            value: markdown.replace('Pricing', 'Prices').replace('Write to us.', 'Call us.'),
          },
        },
      ],
      richText: 'markdown',
    })
    expect(agent.merged).toBe(true)
    const now = await stored(ed)
    // Both edits are there: the other writer's style and the agent's sentence.
    expect(now[0]).toMatchObject({ style: 'h3', children: [{ text: 'Prices' }] })
    expect(now[3]).toEqual(text('k4', 'Questions? Call us.'))
  })

  it('conflicts when both changed the same block', async () => {
    const { ed } = world()
    const { markdown } = await read(ed)
    const first = await ed.call('documents.patch', {
      id: 'article',
      patch: [{ set: { path: ['title'], value: 'Started' } }],
    })
    await ed.call('documents.patch', {
      id: 'article',
      patch: [
        { set: { path: ['body', { _key: 'k4' }, 'children', { _key: 's1' }, 'text'], value: 'Ask us.' } },
      ],
    })
    const error = await failure(
      ed.call('documents.patch', {
        id: 'article',
        ifRev: first.document._rev,
        patch: [{ set: { path: ['body'], value: markdown.replace('Write to us.', 'Call us.') } }],
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('conflict')
    expect((await stored(ed))[3]).toEqual(text('k4', 'Ask us.'))
  })

  it('without history, Markdown written against an older revision is a conflict, not a guess', async () => {
    const { ed } = world({ capabilities: { history: false } })
    const { markdown } = await read(ed)
    const first = await ed.call('documents.patch', {
      id: 'article',
      patch: [{ set: { path: ['title'], value: 'Started' } }],
    })
    await ed.call('documents.patch', { id: 'article', patch: [{ set: { path: ['title'], value: 'Again' } }] })
    const error = await failure(
      ed.call('documents.patch', {
        id: 'article',
        ifRev: first.document._rev,
        patch: [{ set: { path: ['body'], value: markdown.replace('Write to us.', 'Call us.') } }],
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('conflict')
    expect(error.details).toMatchObject({ reason: 'markdown_base' })
  })

  it('patches one block by its key with Markdown, keeping the key', async () => {
    const { ed } = world()
    const result = await ed.call('documents.patch', {
      id: 'article',
      patch: [
        {
          set: {
            path: ['body', { _key: 'k4' }],
            value: 'Questions? **Call** us.\n\nWe answer within a day.',
          },
        },
      ],
      richText: 'markdown',
    })
    expect(result.changed).toBe(true)
    const now = await stored(ed)
    expect(now.map((b) => b._key).slice(0, 4)).toEqual(['k1', 'k2', 'k3', 'k4'])
    expect(now).toHaveLength(5)
    expect(now[3]).toMatchObject({
      children: [{ text: 'Questions? ' }, { text: 'Call', marks: ['strong'] }, { text: ' us.' }],
    })
    expect(now[4]).toMatchObject({ children: [{ text: 'We answer within a day.' }] })
  })

  it('inserts Markdown blocks in order at an anchor', async () => {
    const { ed } = world()
    await ed.call('documents.patch', {
      id: 'article',
      patch: [{ insert: { path: ['body'], value: 'First new.\n\nSecond new.', after: 'k1' } }],
      richText: 'markdown',
    })
    const now = await stored(ed)
    expect(
      now.map((b) =>
        b._type === 'block' ? (b as { children: { text: string }[] }).children[0]?.text : b._type,
      ),
    ).toEqual(['Pricing', 'First new.', 'Second new.', 'See ', 'callToAction', 'Questions? Write to us.'])
  })

  it('sets a field that has nothing stored yet', async () => {
    const { ed } = world()
    await ed.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['body'], value: 'A first paragraph.', expect: null } }],
      richText: 'markdown',
    })
    const { document } = await ed.call('documents.get', { id: 'hello', perspective: 'draft' })
    expect(bodyOf(document!)).toMatchObject([{ _type: 'block', children: [{ text: 'A first paragraph.' }] }])
  })

  it('refuses Markdown that would lose stored content or block identity', async () => {
    const odd = doc('odd', 'post', {
      ...hello,
      _id: 'odd',
      _translationKey: 'odd',
      slug: 'odd',
      body: [text('a', 'Odd', { style: 'h2', listItem: 'bullet', level: 1 }), text('b', 'Fine.')],
    })
    const { ed, store } = setup({ documents: [ada, odd] })
    const { document } = await ed.call('documents.get', { id: 'odd', richText: 'markdown' })
    const error = await failure(
      ed.call('documents.patch', {
        id: 'odd',
        patch: [{ set: { path: ['body'], value: (document!.body as string).replace('Fine.', 'Changed.') } }],
        richText: 'markdown',
      }),
    )
    expect(error.code).toBe('validation')
    expect(error.details).toMatchObject({ rule: 'markdown', problems: [{ kind: 'identity' }] })
    expect(store.writes).toBe(0)
    // The way out the error names: patch the one block.
    const fixed = await ed.call('documents.patch', {
      id: 'odd',
      patch: [{ set: { path: ['body', { _key: 'b' }], value: 'Changed.' } }],
      richText: 'markdown',
    })
    expect(fixed.changed).toBe(true)
  })

  it('patchMany and validate take the option too', async () => {
    const { ed } = world()
    const { markdown, rev } = await read(ed)
    const edited = markdown.replace('Write to us.', 'Call us.')
    const checked = await ed.call('documents.validate', {
      patch: { id: 'article', ifRev: rev, patch: [{ set: { path: ['body'], value: edited } }] },
      richText: 'markdown',
    })
    expect(checked.ok).toBe(true)
    const many = await ed.call('documents.patchMany', {
      patches: [{ id: 'article', ifRev: rev, patch: [{ set: { path: ['body'], value: edited } }] }],
      richText: 'markdown',
    })
    expect(many.results).toMatchObject([{ id: 'article', ok: true, changed: true }])
    expect((await stored(ed))[3]).toEqual(text('k4', 'Questions? Call us.'))
  })
})
