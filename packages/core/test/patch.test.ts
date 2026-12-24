import { describe, expect, it } from 'vitest'
import {
  applyPatch,
  applyPatchSteps,
  findPatchConflicts,
  getAtPath,
  isVandraError,
  lookupPath,
  type Patch,
  type PatchConflictDetails,
  type PatchStep,
  type StoredDocument,
  type VandraError,
  valuesEqual,
} from '../src/index.js'

/** The example page from spec section 03, at the revision the writer saw. */
function page(): StoredDocument {
  return {
    _id: 'hello-world',
    _type: 'page',
    _rev: 'rev-1',
    _createdAt: '2026-12-01T09:00:00.000Z',
    _updatedAt: '2026-12-01T09:00:00.000Z',
    _updatedBy: 'github:1',
    title: 'Hello, world',
    publishedAt: '2026-12-01T09:00:00.000Z',
    seo: { description: 'A page' },
    tags: ['a', 'b'],
    blocks: [
      { _key: 'a1f3', _type: 'hero', heading: 'Welcome', image: { _ref: '01jf3k7c9e', alt: '' } },
      { _key: 'b82d', _type: 'quote', text: 'It works.', by: 'Ada' },
      { _key: 'c900', _type: 'quote', text: 'Third.' },
    ],
  }
}

/** The same page after someone else wrote to it. */
function moved(change: (doc: StoredDocument) => void): StoredDocument {
  const doc = page()
  doc._rev = 'rev-2'
  change(doc)
  return doc
}

const keys = (doc: StoredDocument): string[] => (doc.blocks as { _key: string }[]).map((block) => block._key)

function failure(run: () => unknown): VandraError {
  try {
    run()
  } catch (error) {
    if (isVandraError(error)) return error
    throw error
  }
  throw new Error('Expected a VandraError')
}

function conflictOf(current: StoredDocument, patch: PatchStep[], ifRev = 'rev-1'): PatchConflictDetails {
  const error = failure(() => applyPatch(current, { id: 'hello-world', ifRev, patch }))
  expect(error.code).toBe('conflict')
  return error.details as PatchConflictDetails
}

describe('applying steps', () => {
  it('applies the example patch from the spec', () => {
    const before = page()
    const patch: Patch = {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { set: { path: ['title'], value: 'Hello again', expect: 'Hello, world' } },
        { set: { path: ['blocks', { _key: 'a1f3' }, 'heading'], value: 'Welcome back', expect: 'Welcome' } },
        { insert: { path: ['blocks'], after: 'b82d', value: { _type: 'quote', text: 'New.' } } },
        { set: { path: ['subtitle'], value: 'A fresh start', expect: null } },
        { unset: { path: ['publishedAt'], expect: '2026-12-01T09:00:00.000Z' } },
      ],
    }
    const { document, merged, changed } = applyPatch(before, patch, { generateKey: () => 'newkey01' })

    expect(merged).toBe(false)
    expect(changed).toBe(true)
    expect(document.title).toBe('Hello again')
    expect(document.subtitle).toBe('A fresh start')
    expect('publishedAt' in document).toBe(false)
    expect(keys(document)).toEqual(['a1f3', 'b82d', 'newkey01', 'c900'])
    expect(getAtPath(document, ['blocks', { _key: 'a1f3' }, 'heading'])).toBe('Welcome back')
    expect(getAtPath(document, ['blocks', { _key: 'newkey01' }])).toEqual({
      _key: 'newkey01',
      _type: 'quote',
      text: 'New.',
    })
    // System fields are left for the operation, and the input is not touched.
    expect(document._rev).toBe('rev-1')
    expect(before).toEqual(page())
  })

  it('sets nested fields and makes the objects on the way', () => {
    const doc = applyPatchSteps(page(), [
      { set: { path: ['seo', 'title'], value: 'SEO' } },
      { set: { path: ['social', 'card', 'title'], value: 'Card' } },
      { set: { path: ['blocks', { _key: 'a1f3' }, 'image', 'alt'], value: 'A wave' } },
    ])
    expect(doc.seo).toEqual({ description: 'A page', title: 'SEO' })
    expect(doc.social).toEqual({ card: { title: 'Card' } })
    expect(getAtPath(doc, ['blocks', { _key: 'a1f3' }, 'image'])).toEqual({
      _ref: '01jf3k7c9e',
      alt: 'A wave',
    })
  })

  it('replaces a whole array item and keeps its key', () => {
    const doc = applyPatchSteps(page(), [
      { set: { path: ['blocks', { _key: 'b82d' }], value: { _type: 'quote', text: 'Replaced.' } } },
    ])
    expect(getAtPath(doc, ['blocks', { _key: 'b82d' }])).toEqual({
      _key: 'b82d',
      _type: 'quote',
      text: 'Replaced.',
    })
    expect(keys(doc)).toEqual(['a1f3', 'b82d', 'c900'])
  })

  it('gives every object inside a set array a unique key', () => {
    let n = 0
    const doc = applyPatchSteps(
      page(),
      [
        {
          set: {
            path: ['blocks'],
            value: [
              { _type: 'quote', text: 'One' },
              { _key: 'mine', _type: 'quote', text: 'Two' },
              { _type: 'list', items: [{ label: 'x' }] },
            ],
          },
        },
      ],
      { generateKey: () => `gen${n++}` },
    )
    expect(keys(doc)).toEqual(['gen0', 'mine', 'gen1'])
    expect(getAtPath(doc, ['blocks', { _key: 'gen1' }, 'items'])).toEqual([{ _key: 'gen2', label: 'x' }])
  })

  it('unsets a field, and unsetting an absent one changes nothing', () => {
    const first = applyPatch(page(), {
      id: 'hello-world',
      patch: [{ unset: { path: ['seo', 'description'] } }],
    })
    expect(first.document.seo).toEqual({})
    expect(first.changed).toBe(true)

    const again = applyPatch(first.document, {
      id: 'hello-world',
      patch: [
        { unset: { path: ['seo', 'description'] } },
        { unset: { path: ['nothing', 'here'] } },
        { unset: { path: ['blocks', { _key: 'gone' }, 'heading'] } },
      ],
    })
    expect(again.changed).toBe(false)
    expect(again.document).toEqual(first.document)
  })

  it('inserts before, after and at the end, and makes the array when it is absent', () => {
    const doc = applyPatchSteps(page(), [
      { insert: { path: ['blocks'], before: 'a1f3', value: { _key: 'first', _type: 'quote' } } },
      { insert: { path: ['blocks'], after: 'a1f3', value: { _key: 'second', _type: 'quote' } } },
      { insert: { path: ['blocks'], value: { _key: 'last', _type: 'quote' } } },
      { insert: { path: ['tags'], value: 'c' } },
      { insert: { path: ['related'], value: { _key: 'r1', _ref: 'other' } } },
      { insert: { path: ['blocks', { _key: 'last' }, 'items'], value: { _key: 'i1', label: 'x' } } },
    ])
    expect(keys(doc)).toEqual(['first', 'a1f3', 'second', 'b82d', 'c900', 'last'])
    expect(doc.tags).toEqual(['a', 'b', 'c'])
    expect(doc.related).toEqual([{ _key: 'r1', _ref: 'other' }])
    expect(getAtPath(doc, ['blocks', { _key: 'last' }, 'items', { _key: 'i1' }, 'label'])).toBe('x')
  })

  it('lets a later step use what an earlier one made', () => {
    const doc = applyPatchSteps(page(), [
      { insert: { path: ['blocks'], value: { _key: 'new1', _type: 'hero' } } },
      { set: { path: ['blocks', { _key: 'new1' }, 'heading'], value: 'Fresh', expect: null } },
      { move: { path: ['blocks'], key: 'new1', before: 'a1f3' } },
    ])
    expect(keys(doc)).toEqual(['new1', 'a1f3', 'b82d', 'c900'])
    expect(getAtPath(doc, ['blocks', { _key: 'new1' }, 'heading'])).toBe('Fresh')
  })

  it('moves items by key', () => {
    const run = (step: PatchStep) => keys(applyPatchSteps(page(), [step]))
    expect(run({ move: { path: ['blocks'], key: 'c900', before: 'a1f3' } })).toEqual(['c900', 'a1f3', 'b82d'])
    expect(run({ move: { path: ['blocks'], key: 'a1f3', after: 'b82d' } })).toEqual(['b82d', 'a1f3', 'c900'])
    expect(run({ move: { path: ['blocks'], key: 'a1f3' } })).toEqual(['b82d', 'c900', 'a1f3'])

    const still = applyPatch(page(), {
      id: 'hello-world',
      patch: [{ move: { path: ['blocks'], key: 'b82d', after: 'a1f3' } }],
    })
    expect(still.changed).toBe(false)
  })

  it('removes an item, and removing one that is gone is not an error', () => {
    const doc = applyPatchSteps(page(), [{ remove: { path: ['blocks'], key: 'b82d' } }])
    expect(keys(doc)).toEqual(['a1f3', 'c900'])

    const again = applyPatch(doc, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { remove: { path: ['blocks'], key: 'b82d' } },
        { remove: { path: ['noSuchArray'], key: 'x' } },
        { remove: { path: ['blocks', { _key: 'gone' }, 'items'], key: 'x' } },
      ],
    })
    expect(again.changed).toBe(false)
    expect(again.document).toEqual(doc)
  })
})

describe('a patch that can never apply', () => {
  const cases: [string, unknown, string][] = [
    ['an unknown step', { replace: { path: ['title'], value: 'x' } }, 'malformed_step'],
    ['two steps in one', { set: { path: ['a'], value: 1 }, unset: { path: ['a'] } }, 'malformed_step'],
    ['an empty path', { set: { path: [], value: 'x' } }, 'invalid_path'],
    ['a path that starts with a selector', { set: { path: [{ _key: 'a1f3' }], value: {} } }, 'invalid_path'],
    [
      'a selector after a selector',
      { set: { path: ['blocks', { _key: 'a' }, { _key: 'b' }], value: {} } },
      'invalid_path',
    ],
    ['a numeric index', { set: { path: ['blocks', 0, 'heading'], value: 'x' } }, 'invalid_path'],
    ['a system field', { set: { path: ['_id'], value: 'other' } }, 'system_field'],
    ['unsetting a system field', { unset: { path: ['_rev'] } }, 'system_field'],
    ['changing a key', { set: { path: ['blocks', { _key: 'a1f3' }, '_key'], value: 'x' } }, 'system_field'],
    ['__proto__ in a path', { set: { path: ['seo', '__proto__', 'x'], value: 1 } }, 'invalid_path'],
    ['setting null', { set: { path: ['title'], value: null } }, 'invalid_value'],
    ['a set with no value', { set: { path: ['title'] } }, 'invalid_value'],
    ['null inside a value', { set: { path: ['seo'], value: { title: null } } }, 'invalid_value'],
    ['a number that is not finite', { set: { path: ['count'], value: Number.NaN } }, 'invalid_value'],
    ['a value that is not JSON', { set: { path: ['when'], value: new Date(0) } }, 'invalid_value'],
    [
      'a repeated key in a value',
      { set: { path: ['blocks'], value: [{ _key: 'a' }, { _key: 'a' }] } },
      'invalid_value',
    ],
    ['a scalar for an item', { set: { path: ['blocks', { _key: 'a1f3' }], value: 'x' } }, 'invalid_value'],
    [
      'another key for an item',
      { set: { path: ['blocks', { _key: 'a1f3' }], value: { _key: 'zzz' } } },
      'invalid_value',
    ],
    ['unset of an item', { unset: { path: ['blocks', { _key: 'a1f3' }] } }, 'invalid_path'],
    ['insert at an item', { insert: { path: ['blocks', { _key: 'a1f3' }], value: {} } }, 'invalid_path'],
    [
      'insert with both anchors',
      { insert: { path: ['blocks'], value: {}, before: 'a', after: 'b' } },
      'malformed_step',
    ],
    ['insert with no value', { insert: { path: ['blocks'] } }, 'invalid_value'],
    ['move with no key', { move: { path: ['blocks'] } }, 'malformed_step'],
    ['move next to itself', { move: { path: ['blocks'], key: 'a1f3', after: 'a1f3' } }, 'malformed_step'],
    ['remove with no key', { remove: { path: ['blocks'] } }, 'malformed_step'],
    [
      'remove expecting a non-item',
      { remove: { path: ['blocks'], key: 'b82d', expect: null } },
      'malformed_step',
    ],
  ]

  it.each(cases)('rejects %s', (_name, step, reason) => {
    // Checked the same way whether or not the revision moved.
    for (const ifRev of ['rev-1', 'rev-0']) {
      const error = failure(() =>
        applyPatch(page(), { id: 'hello-world', ifRev, patch: [step as PatchStep] }),
      )
      expect(error.code).toBe('validation')
      expect(error.details).toMatchObject({ step: 0, reason })
    }
  })

  it('rejects a patch for another document', () => {
    const error = failure(() => applyPatch(page(), { id: 'other', patch: [] }))
    expect(error.code).toBe('validation')
    expect(error.details).toMatchObject({ reason: 'wrong_document' })
  })

  it('reports a target that does not exist as the patch at fault when the writer saw this revision', () => {
    const cases: [PatchStep, string, unknown[]][] = [
      [
        { set: { path: ['blocks', { _key: 'nope' }, 'heading'], value: 'x' } },
        'missing_item',
        ['blocks', { _key: 'nope' }],
      ],
      [
        { set: { path: ['missing', { _key: 'k' }, 'x'], value: 'x' } },
        'missing_item',
        ['missing', { _key: 'k' }],
      ],
      [{ set: { path: ['title', 'deep'], value: 'x' } }, 'wrong_shape', ['title']],
      [{ set: { path: ['seo', { _key: 'k' }], value: {} } }, 'wrong_shape', ['seo']],
      [
        { insert: { path: ['blocks'], after: 'nope', value: {} } },
        'missing_item',
        ['blocks', { _key: 'nope' }],
      ],
      [
        { insert: { path: ['fresh'], after: 'nope', value: {} } },
        'missing_item',
        ['fresh', { _key: 'nope' }],
      ],
      [{ insert: { path: ['title'], value: 'x' } }, 'wrong_shape', ['title']],
      [
        { insert: { path: ['blocks'], value: { _key: 'a1f3' } } },
        'duplicate_key',
        ['blocks', { _key: 'a1f3' }],
      ],
      [{ move: { path: ['blocks'], key: 'nope' } }, 'missing_item', ['blocks', { _key: 'nope' }]],
      [
        { move: { path: ['blocks'], key: 'a1f3', before: 'nope' } },
        'missing_item',
        ['blocks', { _key: 'nope' }],
      ],
      [{ remove: { path: ['title'], key: 'x' } }, 'wrong_shape', ['title']],
    ]
    for (const [step, reason, path] of cases) {
      for (const ifRev of ['rev-1', undefined]) {
        const patch: Patch = { id: 'hello-world', patch: [step], ...(ifRev ? { ifRev } : {}) }
        const error = failure(() => applyPatch(page(), patch))
        expect(error.code).toBe('validation')
        expect(error.details).toMatchObject({ step: 0, reason })
        expect(error.path).toEqual(path)
      }
    }
  })

  it('applies nothing when a later step fails', () => {
    const before = page()
    failure(() =>
      applyPatchSteps(before, [
        { set: { path: ['title'], value: 'Changed' } },
        { move: { path: ['blocks'], key: 'nope' } },
      ]),
    )
    expect(before).toEqual(page())
  })
})

describe('revisions and concurrent edits', () => {
  it('applies without looking at expect when ifRev matches', () => {
    const { document, merged } = applyPatch(page(), {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [{ set: { path: ['title'], value: 'New', expect: 'not what is there' } }],
    })
    expect(document.title).toBe('New')
    expect(merged).toBe(false)
  })

  it('is last-writer-wins with no ifRev for steps that state no expect', () => {
    const current = moved((doc) => {
      doc.title = 'Theirs'
    })
    const { document, merged } = applyPatch(current, {
      id: 'hello-world',
      patch: [{ set: { path: ['title'], value: 'Mine' } }, { unset: { path: ['publishedAt'] } }],
    })
    expect(document.title).toBe('Mine')
    expect('publishedAt' in document).toBe(false)
    expect(merged).toBe(false)
  })

  it('checks an expect that is stated even with no ifRev', () => {
    const current = moved((doc) => {
      doc.title = 'Theirs'
    })
    const error = failure(() =>
      applyPatch(current, {
        id: 'hello-world',
        patch: [
          { set: { path: ['title'], value: 'Mine', expect: 'Hello, world' } },
          { unset: { path: ['publishedAt'], expect: '2020-01-01T00:00:00.000Z' } },
          { set: { path: ['subtitle'], value: 'Unguarded' } },
        ],
      }),
    )
    expect(error.code).toBe('conflict')
    const details = error.details as PatchConflictDetails
    expect('ifRev' in details).toBe(false)
    expect(details.currentRev).toBe('rev-2')
    expect(details.conflicts).toEqual([
      { step: 0, path: ['title'], reason: 'changed', expected: 'Hello, world', actual: 'Theirs' },
      {
        step: 1,
        path: ['publishedAt'],
        reason: 'changed',
        expected: '2020-01-01T00:00:00.000Z',
        actual: '2026-12-01T09:00:00.000Z',
      },
    ])

    // Expectations that hold let the write through, next to steps that state none.
    const ok = applyPatch(current, {
      id: 'hello-world',
      patch: [
        { set: { path: ['title'], value: 'Mine', expect: 'Theirs' } },
        { set: { path: ['subtitle'], value: 'New', expect: null } },
        { set: { path: ['seo', 'description'], value: 'Unguarded' } },
      ],
    })
    expect(ok.document).toMatchObject({ title: 'Mine', subtitle: 'New', seo: { description: 'Unguarded' } })
    expect(ok.merged).toBe(false)
    // A value already in place is done, whatever was expected.
    const same = applyPatch(current, {
      id: 'hello-world',
      patch: [{ set: { path: ['title'], value: 'Theirs', expect: 'Hello, world' } }],
    })
    expect(same.changed).toBe(false)
  })

  it('a patch that could never apply is still a validation error with no ifRev', () => {
    const error = failure(() =>
      applyPatch(page(), {
        id: 'hello-world',
        patch: [{ set: { path: ['blocks', { _key: 'nope' }, 'text'], value: 'x', expect: 'y' } }],
      }),
    )
    expect(error.code).toBe('validation')
  })

  it('remove with expect is refused when the item changed, with a stale ifRev or none', () => {
    const quote = { _key: 'b82d', _type: 'quote', text: 'It works.', by: 'Ada' }
    const step: PatchStep = { remove: { path: ['blocks'], key: 'b82d', expect: quote } }
    const edited = moved((doc) => {
      ;(doc.blocks as Array<Record<string, unknown>>)[1]!.text = 'It works well.'
    })
    for (const ifRev of ['rev-1', undefined]) {
      const error = failure(() =>
        applyPatch(edited, { id: 'hello-world', patch: [step], ...(ifRev ? { ifRev } : {}) }),
      )
      expect(error.code).toBe('conflict')
      expect((error.details as PatchConflictDetails).conflicts).toEqual([
        {
          step: 0,
          path: ['blocks', { _key: 'b82d' }],
          reason: 'changed',
          expected: quote,
          actual: { ...quote, text: 'It works well.' },
        },
      ])
    }
    // The item is as expected: it goes, on top of someone else's change elsewhere.
    const elsewhere = moved((doc) => {
      doc.title = 'Theirs'
    })
    for (const ifRev of ['rev-1', undefined]) {
      const { document } = applyPatch(elsewhere, {
        id: 'hello-world',
        patch: [step],
        ...(ifRev ? { ifRev } : {}),
      })
      expect(keys(document)).toEqual(['a1f3', 'c900'])
    }
    // Already gone is done, and without expect the removal goes through as before.
    const gone = moved((doc) => {
      doc.blocks = (doc.blocks as unknown[]).slice(0, 1)
    })
    expect(applyPatch(gone, { id: 'hello-world', ifRev: 'rev-1', patch: [step] }).changed).toBe(false)
    const plain = applyPatch(edited, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [{ remove: { path: ['blocks'], key: 'b82d' } }],
    })
    expect(keys(plain.document)).toEqual(['a1f3', 'c900'])
  })

  it('an insert and a remove of the same item in one patch agree', () => {
    const item = { _key: 'new1', _type: 'quote', text: 'Short-lived.' }
    const { document } = applyPatch(
      moved((doc) => {
        doc.title = 'Theirs'
      }),
      {
        id: 'hello-world',
        ifRev: 'rev-1',
        patch: [
          { insert: { path: ['blocks'], value: item } },
          { remove: { path: ['blocks'], key: 'new1', expect: item } },
        ],
      },
    )
    expect(keys(document)).toEqual(['a1f3', 'b82d', 'c900'])
  })

  it('merges when the other writer changed different fields and blocks', () => {
    const current = moved((doc) => {
      doc.seo = { description: 'Theirs' }
      ;(doc.blocks as Record<string, unknown>[])[1]!.text = 'Their quote'
      ;(doc.blocks as unknown[]).reverse()
    })
    const { document, merged } = applyPatch(current, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { set: { path: ['title'], value: 'Mine', expect: 'Hello, world' } },
        { set: { path: ['blocks', { _key: 'a1f3' }, 'heading'], value: 'My heading', expect: 'Welcome' } },
        {
          set: {
            path: ['blocks', { _key: 'a1f3' }, 'image'],
            value: { _ref: 'new' },
            expect: { alt: '', _ref: '01jf3k7c9e' },
          },
        },
        { unset: { path: ['publishedAt'], expect: '2026-12-01T09:00:00.000Z' } },
        { insert: { path: ['blocks'], after: 'b82d', value: { _key: 'mine', _type: 'quote' } } },
        { move: { path: ['blocks'], key: 'c900', after: 'mine' } },
        { remove: { path: ['blocks'], key: 'nope' } },
      ],
    })
    expect(merged).toBe(true)
    expect(document).toMatchObject({ _rev: 'rev-2', title: 'Mine', seo: { description: 'Theirs' } })
    expect('publishedAt' in document).toBe(false)
    expect(keys(document)).toEqual(['b82d', 'mine', 'c900', 'a1f3'])
    expect(getAtPath(document, ['blocks', { _key: 'b82d' }, 'text'])).toBe('Their quote')
    expect(getAtPath(document, ['blocks', { _key: 'a1f3' }])).toMatchObject({
      heading: 'My heading',
      image: { _ref: 'new' },
    })
  })

  it('conflicts when the same field changed, and reports the current document and the paths', () => {
    const current = moved((doc) => {
      doc.title = 'Theirs'
      ;(doc.blocks as Record<string, unknown>[])[0]!.heading = 'Their heading'
    })
    const error = failure(() =>
      applyPatch(current, {
        id: 'hello-world',
        ifRev: 'rev-1',
        patch: [
          { set: { path: ['title'], value: 'Mine', expect: 'Hello, world' } },
          { set: { path: ['seo', 'description'], value: 'Mine', expect: 'A page' } },
          { set: { path: ['blocks', { _key: 'a1f3' }, 'heading'], value: 'Mine', expect: 'Welcome' } },
        ],
      }),
    )
    expect(error.code).toBe('conflict')
    expect(error.path).toEqual(['title'])
    const details = error.details as PatchConflictDetails
    expect(details).toMatchObject({ id: 'hello-world', ifRev: 'rev-1', currentRev: 'rev-2' })
    expect(details.current).toBe(current)
    expect(details.paths).toEqual([['title'], ['blocks', { _key: 'a1f3' }, 'heading']])
    expect(details.conflicts).toEqual([
      { step: 0, path: ['title'], reason: 'changed', expected: 'Hello, world', actual: 'Theirs' },
      {
        step: 2,
        path: ['blocks', { _key: 'a1f3' }, 'heading'],
        reason: 'changed',
        expected: 'Welcome',
        actual: 'Their heading',
      },
    ])
    // The error survives being sent as JSON.
    expect(JSON.parse(JSON.stringify(error)).details.conflicts).toEqual(details.conflicts)
    // Nothing was applied.
    expect(current.title).toBe('Theirs')
  })

  it('is strict when a step states no expectation', () => {
    const current = moved((doc) => {
      doc.seo = { description: 'Unrelated' }
    })
    const details = conflictOf(current, [
      { set: { path: ['title'], value: 'Mine' } },
      { unset: { path: ['publishedAt'] } },
    ])
    expect(details.conflicts).toEqual([
      { step: 0, path: ['title'], reason: 'no_expectation' },
      { step: 1, path: ['publishedAt'], reason: 'no_expectation' },
    ])
    // The message says why, rather than claiming the edits overlap.
    let message = ''
    try {
      applyPatch(current, {
        id: 'hello-world',
        ifRev: 'rev-1',
        patch: [{ set: { path: ['title'], value: 'Mine' } }],
      })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('state no expected value (`expect`)')
    expect(message).not.toContain('overlap')
  })

  it('treats expect: null as "this field was absent"', () => {
    const untouched = moved(() => {})
    const ok = applyPatch(untouched, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { set: { path: ['subtitle'], value: 'A fresh start', expect: null } },
        { set: { path: ['social', 'card'], value: { title: 'x' }, expect: null } },
      ],
    })
    expect(ok.document).toMatchObject({ subtitle: 'A fresh start', social: { card: { title: 'x' } } })

    const filled = moved((doc) => {
      doc.subtitle = 'Theirs'
    })
    expect(
      conflictOf(filled, [{ set: { path: ['subtitle'], value: 'Mine', expect: null } }]).conflicts,
    ).toEqual([{ step: 0, path: ['subtitle'], reason: 'changed', expected: null, actual: 'Theirs' }])

    const cleared = moved((doc) => {
      delete doc.title
    })
    expect(
      conflictOf(cleared, [{ set: { path: ['title'], value: 'Mine', expect: 'Hello, world' } }]).conflicts,
    ).toEqual([{ step: 0, path: ['title'], reason: 'changed', expected: 'Hello, world', actual: null }])
  })

  it('checks the expectation that an unset carries', () => {
    const same = moved(() => {})
    const ok = applyPatch(same, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [{ unset: { path: ['publishedAt'], expect: '2026-12-01T09:00:00.000Z' } }],
    })
    expect('publishedAt' in ok.document).toBe(false)

    const rescheduled = moved((doc) => {
      doc.publishedAt = '2027-01-01T00:00:00.000Z'
    })
    expect(
      conflictOf(rescheduled, [{ unset: { path: ['publishedAt'], expect: '2026-12-01T09:00:00.000Z' } }])
        .conflicts,
    ).toEqual([
      {
        step: 0,
        path: ['publishedAt'],
        reason: 'changed',
        expected: '2026-12-01T09:00:00.000Z',
        actual: '2027-01-01T00:00:00.000Z',
      },
    ])

    // An unset that claims the field was absent can only find it absent or conflict.
    expect(conflictOf(same, [{ unset: { path: ['publishedAt'], expect: null } }]).conflicts[0]).toMatchObject(
      {
        reason: 'changed',
        expected: null,
      },
    )
  })

  it('counts a step whose outcome is already in place as done', () => {
    const current = moved((doc) => {
      doc.title = 'Same change'
      delete doc.publishedAt
      ;(doc.blocks as unknown[]).splice(1, 1)
      ;(doc.blocks as unknown[]).push({ _key: 'dup', _type: 'quote', text: 'Sent twice' })
    })
    const { document, merged, changed } = applyPatch(current, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { set: { path: ['title'], value: 'Same change', expect: 'Hello, world' } },
        { set: { path: ['title'], value: 'Same change' } },
        { unset: { path: ['publishedAt'], expect: '2026-12-01T09:00:00.000Z' } },
        { unset: { path: ['publishedAt'] } },
        { unset: { path: ['blocks', { _key: 'b82d' }, 'by'], expect: 'Ada' } },
        { remove: { path: ['blocks'], key: 'b82d' } },
        { insert: { path: ['blocks'], value: { _type: 'quote', text: 'Sent twice', _key: 'dup' } } },
      ],
    })
    expect(merged).toBe(true)
    expect(changed).toBe(false)
    expect(document).toEqual(current)
  })

  it('conflicts when an item that a step names is gone', () => {
    const current = moved((doc) => {
      ;(doc.blocks as unknown[]).splice(0, 1)
    })
    const details = conflictOf(current, [
      { set: { path: ['blocks', { _key: 'a1f3' }, 'heading'], value: 'Mine', expect: 'Welcome' } },
      { set: { path: ['blocks', { _key: 'a1f3' }, 'subheading'], value: 'Mine', expect: null } },
      { insert: { path: ['blocks'], before: 'a1f3', value: { _type: 'quote' } } },
      { move: { path: ['blocks'], key: 'a1f3' } },
      { move: { path: ['blocks'], key: 'c900', before: 'a1f3' } },
      { insert: { path: ['blocks', { _key: 'a1f3' }, 'items'], value: { label: 'x' } } },
      { insert: { path: ['blocks'], value: { _key: 'b82d', _type: 'hero' } } },
    ])
    const gone = ['blocks', { _key: 'a1f3' }]
    expect(details.conflicts).toEqual([
      { step: 0, path: gone, reason: 'missing_item' },
      { step: 1, path: gone, reason: 'missing_item' },
      { step: 2, path: gone, reason: 'missing_item' },
      { step: 3, path: gone, reason: 'missing_item' },
      { step: 4, path: gone, reason: 'missing_item' },
      { step: 5, path: gone, reason: 'missing_item' },
      {
        step: 6,
        path: ['blocks', { _key: 'b82d' }],
        reason: 'duplicate_key',
        actual: { _key: 'b82d', _type: 'quote', text: 'It works.', by: 'Ada' },
      },
    ])
  })

  it('conflicts when a field changed shape under the path', () => {
    const current = moved((doc) => {
      doc.seo = 'now a string'
      doc.blocks = { not: 'an array' }
    })
    const details = conflictOf(current, [
      { set: { path: ['seo', 'title'], value: 'x', expect: null } },
      { insert: { path: ['blocks'], value: { _type: 'quote' } } },
    ])
    expect(details.conflicts).toMatchObject([
      { step: 0, path: ['seo'], reason: 'changed' },
      { step: 1, path: ['blocks'], reason: 'changed' },
    ])
  })

  it('checks each step against the result of the steps before it', () => {
    const current = moved((doc) => {
      doc.seo = { description: 'Unrelated' }
    })
    const { document } = applyPatch(current, {
      id: 'hello-world',
      ifRev: 'rev-1',
      patch: [
        { set: { path: ['title'], value: 'Second', expect: 'Hello, world' } },
        { set: { path: ['title'], value: 'Third', expect: 'Second' } },
        { insert: { path: ['blocks'], value: { _key: 'new1', _type: 'hero' } } },
        { set: { path: ['blocks', { _key: 'new1' }, 'heading'], value: 'Fresh', expect: null } },
      ],
    })
    expect(document.title).toBe('Third')
    expect(getAtPath(document, ['blocks', { _key: 'new1' }, 'heading'])).toBe('Fresh')
  })

  it('lists conflicts without applying anything', () => {
    const current = moved((doc) => {
      doc.title = 'Theirs'
    })
    expect(
      findPatchConflicts(current, [{ set: { path: ['seo', 'description'], value: 'x', expect: 'A page' } }]),
    ).toEqual([])
    expect(
      findPatchConflicts(current, [{ set: { path: ['title'], value: 'x', expect: 'Hello, world' } }]),
    ).toEqual([{ step: 0, path: ['title'], reason: 'changed', expected: 'Hello, world', actual: 'Theirs' }])
    expect(current.title).toBe('Theirs')
  })
})

describe('paths and values', () => {
  it('says how far a path got', () => {
    const doc = page()
    expect(lookupPath(doc, ['title'])).toEqual({ status: 'found', value: 'Hello, world' })
    expect(lookupPath(doc, ['subtitle'])).toEqual({ status: 'absent' })
    expect(lookupPath(doc, ['social', 'card', 'title'])).toEqual({ status: 'absent' })
    expect(lookupPath(doc, ['blocks', { _key: 'x' }, 'heading'])).toEqual({
      status: 'missing_item',
      at: ['blocks', { _key: 'x' }],
    })
    expect(lookupPath(doc, ['social', 'links', { _key: 'x' }, 'url'])).toEqual({
      status: 'missing_item',
      at: ['social', 'links', { _key: 'x' }],
    })
    expect(lookupPath(doc, ['title', 'x'])).toEqual({ status: 'mismatch', at: ['title'], wanted: 'object' })
    expect(lookupPath(doc, ['seo', { _key: 'x' }])).toEqual({
      status: 'mismatch',
      at: ['seo'],
      wanted: 'array',
    })
    // Only own fields count.
    expect(lookupPath(doc, ['seo', 'constructor'])).toEqual({ status: 'absent' })
    expect(getAtPath(doc, ['blocks', { _key: 'b82d' }, 'by'])).toBe('Ada')
  })

  it('compares stored values', () => {
    expect(valuesEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true)
    expect(valuesEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(valuesEqual([1, 2], [2, 1])).toBe(false)
    expect(valuesEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
    expect(valuesEqual({ a: 1 }, [1])).toBe(false)
    expect(valuesEqual('1', 1)).toBe(false)
    expect(valuesEqual(undefined, undefined)).toBe(true)
  })
})
