import { describe, expect, it } from 'vitest'
import {
  applyPatchSteps,
  defineSchema,
  defineType,
  diffBlocks,
  f,
  type PortableText,
  validateValue,
} from '../../src/index.js'
import {
  fromMarkdown,
  normalizeMarkWhitespace,
  reconcileMarkdown,
  toMarkdown,
  toPortableTextSchema,
} from '../../src/rich-text/markdown-entry.js'

const body = f.richText({
  styles: ['normal', 'h2', 'h3', 'blockquote'],
  lists: ['bullet', 'number'],
  decorators: ['strong', 'em', 'code', 'strike-through', 'sup'],
  annotations: {
    link: f.object({ href: f.string().required(), blank: f.boolean() }),
    internalLink: f.object({ target: f.reference(['post', 'page']).required(), note: f.string() }),
  },
  blocks: {
    callToAction: f.object({ label: f.string(), page: f.reference('page') }),
    figure: f.object({ image: f.asset(), caption: f.string() }),
  },
})

const text = (_key: string, value: string, extra: Record<string, unknown> = {}) => ({
  _type: 'block' as const,
  _key,
  style: 'normal',
  markDefs: [],
  children: [{ _type: 'span' as const, _key: 's1', text: value, marks: [] }],
  ...extra,
})

const article: PortableText = [
  text('k1', 'Pricing', { style: 'h2' }),
  {
    _type: 'block',
    _key: 'k2',
    style: 'normal',
    children: [
      { _type: 'span', _key: 's1', text: 'See the ', marks: [] },
      { _type: 'span', _key: 's2', text: 'full list', marks: ['strong', 'm1'] },
      { _type: 'span', _key: 's3', text: ' or the ', marks: [] },
      { _type: 'span', _key: 's4', text: 'home page', marks: ['m2'] },
      { _type: 'span', _key: 's5', text: ' before you choose.', marks: [] },
    ],
    markDefs: [
      { _type: 'link', _key: 'm1', href: '/pricing' },
      { _type: 'internalLink', _key: 'm2', target: { _ref: 'home' } },
    ],
  },
  { _type: 'callToAction', _key: 'k3', label: 'Start now', page: { _ref: 'signup' } },
  text('k4', 'No card needed', { listItem: 'bullet', level: 1 }),
  text('k5', 'Cancel any time', { listItem: 'bullet', level: 1 }),
  { _type: 'figure', _key: 'k6', image: { _ref: 'img1', alt: 'A chart' }, caption: 'Growth' },
  text('k7', 'Questions? Write to us.'),
]

const md = toMarkdown(body, article)
const write = (markdown: string, stored: PortableText = article) => {
  const result = reconcileMarkdown(body, stored, markdown)
  return { ...result, patch: diffBlocks(['body'], stored, result.value) }
}

describe('schema mapping', () => {
  it('compiles a rich text field into the schema the libraries read', () => {
    const schema = toPortableTextSchema(body)
    expect(schema.styles.map((s) => s.name)).toEqual(['normal', 'h2', 'h3', 'blockquote'])
    expect(schema.annotations.map((a) => a.name)).toEqual(['link', 'internalLink'])
    expect(schema.blockObjects.map((b) => [b.name, b.fields.map((field) => field.name)])).toEqual([
      ['callToAction', ['label', 'page']],
      ['figure', ['image', 'caption']],
    ])
    expect(toPortableTextSchema(body)).toBe(schema)
  })
})

describe('Markdown out', () => {
  it('writes text as Markdown and custom blocks as json:object fences with their keys', () => {
    expect(md).toContain('## Pricing')
    expect(md).toContain('[**full list**](/pricing)')
    expect(md).toContain('- No card needed')
    expect(md).toContain('```json:object')
    expect(md).toContain('"_key": "k3"')
    expect(md).toContain('"_ref": "img1"')
  })

  it('writes an annotation Markdown has no syntax for as a link that names it', () => {
    expect(md).toContain(`[home page](annotation:internalLink '{"target":{"_ref":"home"}}')`)
  })
})

describe('Markdown in, with key reconciliation', () => {
  it('an unchanged round trip is an empty patch and returns the stored blocks themselves', () => {
    const w = write(md)
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([])
    for (const [at, block] of w.value.entries()) expect(block).toBe(article[at])
  })

  it('changing one sentence is a one-block change', () => {
    const w = write(md.replace('Questions? Write to us.', 'Questions? Call us.'))
    expect(w.problems).toEqual([])
    expect(w.value.map((b) => b._key)).toEqual(article.map((b) => b._key))
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ set: { path: ['body', { _key: 'k7' }], expect: article[6] } })
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('editing inside an annotated sentence keeps the block, span and annotation keys', () => {
    const w = write(md.replace('before you choose.', 'before choosing.'))
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    const k2 = w.value[1] as { children: { _key: string }[]; markDefs: Record<string, unknown>[] }
    expect(k2.children.map((c) => c._key)).toEqual(['s1', 's2', 's3', 's4', 's5'])
    expect(k2.markDefs).toEqual([
      { _type: 'link', _key: 'm1', href: '/pricing' },
      { _type: 'internalLink', _key: 'm2', target: { _ref: 'home' } },
    ])
  })

  it('adding a paragraph is one insert, and custom blocks keep their keys', () => {
    const w = write(md.replace('## Pricing\n', '## Pricing\n\nPrices include VAT.\n'))
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ insert: { path: ['body'], after: 'k1' } })
    expect(w.value.filter((b) => b._type !== 'block').map((b) => b._key)).toEqual(['k3', 'k6'])
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('deleting a list item is one remove', () => {
    // The remove says which block it takes out, so an edit someone else made to it is not lost.
    expect(write(md.replace('- Cancel any time\n', '')).patch).toEqual([
      { remove: { path: ['body'], key: 'k5', expect: article.find((block) => block._key === 'k5') } },
    ])
  })

  it('moving a paragraph keeps its key and is one move', () => {
    const parts = md.split('\n\n')
    const last = parts.pop() as string
    const w = write([parts[0], last.trimEnd(), ...parts.slice(1)].join('\n\n'))
    expect(w.problems).toEqual([])
    expect(new Set(w.value.map((b) => b._key))).toEqual(new Set(article.map((b) => b._key)))
    expect(w.patch.filter((step) => 'move' in step)).toHaveLength(1)
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('editing a custom block in its fence is a set on that block', () => {
    const w = write(md.replace('"Start now"', '"Start today"'))
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([
      {
        set: {
          path: ['body', { _key: 'k3' }],
          value: { _type: 'callToAction', _key: 'k3', label: 'Start today', page: { _ref: 'signup' } },
          expect: article[2],
        },
      },
    ])
  })

  it('clearing the field removes every block', () => {
    const w = write('')
    expect(w.value).toEqual([])
    expect(w.patch).toHaveLength(article.length)
  })

  it('reports Markdown the field does not allow, with the line', () => {
    const w = write(`${md}\n#### Too deep\n`)
    expect(w.problems).toEqual([expect.objectContaining({ kind: 'markdown', line: expect.any(Number) })])
    expect(w.problems[0]?.message).toMatch(/h4/)
  })

  it('reports a custom block type the field does not declare', () => {
    const fence = '```json:object\n{"_type": "video", "url": "https://example.com/v"}\n```'
    expect(
      write(`${md}\n${fence}\n`)
        .problems.map((p) => p.message)
        .join('\n'),
    ).toMatch(/video/)
  })

  it('reports an annotation the field does not declare, once', () => {
    const w = write(`${md}\nSee [this](annotation:footnote '{"text":"x"}').\n`)
    expect(w.problems).toHaveLength(1)
    expect(w.problems[0]?.message).toMatch(/"footnote" is not an annotation/)
  })
})

describe('annotations', () => {
  const nasty = `it's "quoted" & <b>bold</b> \\ back ) ] 'single' &amp; é 日本 \n new line`
  const stored: PortableText = [
    {
      _type: 'block',
      _key: 'a',
      style: 'normal',
      children: [
        { _type: 'span', _key: 's1', text: 'One ', marks: [] },
        { _type: 'span', _key: 's2', text: 'two', marks: ['m1'] },
        { _type: 'span', _key: 's3', text: ' and ', marks: [] },
        { _type: 'span', _key: 's4', text: 'three', marks: ['m2'] },
        { _type: 'span', _key: 's5', text: '.', marks: [] },
      ],
      markDefs: [
        { _type: 'internalLink', _key: 'm1', target: { _ref: 'home' }, note: nasty },
        { _type: 'link', _key: 'm2', href: 'https://example.com/a?b=c&d=e', blank: true },
      ],
    },
    text('b', 'Tail.'),
  ]

  it('round-trip any field values, and links with more than an href', () => {
    const out = toMarkdown(body, stored)
    expect(out).toContain('annotation:internalLink')
    // A link with a field Markdown links do not have goes the long way too.
    expect(out).toContain('annotation:link')
    const fresh = fromMarkdown(body, out)
    expect(fresh.problems).toEqual([])
    const block = fresh.value[0] as { markDefs: Record<string, unknown>[] }
    expect(block.markDefs.map(({ _key, ...rest }) => rest)).toEqual([
      { _type: 'internalLink', target: { _ref: 'home' }, note: nasty },
      { _type: 'link', href: 'https://example.com/a?b=c&d=e', blank: true },
    ])
  })

  it('an edit elsewhere in the block keeps them whole', () => {
    const w = write(toMarkdown(body, stored).replace('One ', 'First '), stored)
    expect(w.problems).toEqual([])
    expect((w.value[0] as { markDefs: unknown[] }).markDefs).toEqual(
      (stored[0] as { markDefs: unknown[] }).markDefs,
    )
    expect(w.value[1]).toBe(stored[1])
  })

  it('an agent can write a new one', () => {
    const fresh = fromMarkdown(
      body,
      `Read [the guide](annotation:internalLink '{"target":{"_ref":"guide"}}') or [the site](https://example.com).`,
    )
    expect(fresh.problems).toEqual([])
    expect((fresh.value[0] as { markDefs: Record<string, unknown>[] }).markDefs).toEqual([
      { _type: 'internalLink', _key: expect.any(String), target: { _ref: 'guide' } },
      { _type: 'link', _key: expect.any(String), href: 'https://example.com' },
    ])
  })

  it('reports a plain link where the field has no link annotation', () => {
    const noLinks = f.richText({ annotations: { internalLink: f.object({ target: f.reference('page') }) } })
    const fresh = fromMarkdown(noLinks, 'See [this](https://example.com).')
    expect(fresh.problems).toHaveLength(1)
    expect(fresh.problems[0]?.message).toMatch(/no plain link annotation/)
  })
})

describe('the default link annotation (review 9.3)', () => {
  it('a field that names no annotations allows link with an href', async () => {
    const plain = f.richText()
    expect(Object.keys(plain.def.annotations ?? {})).toEqual(['link'])
    const fresh = fromMarkdown(plain, 'See [the site](https://example.com).')
    expect(fresh.problems).toEqual([])
    const block = fresh.value[0] as { markDefs: Record<string, unknown>[] }
    expect(block.markDefs).toEqual([{ _type: 'link', _key: expect.any(String), href: 'https://example.com' }])
    const schema = defineSchema({ types: [defineType({ name: 'note', fields: { plain } })] })
    expect((await validateValue(schema, plain, fresh.value, { level: 'complete' })).issues).toEqual([])
    expect(toMarkdown(plain, fresh.value).trim()).toBe('See [the site](https://example.com).')
  })

  it('also when other options are given', () => {
    expect(Object.keys(f.richText({ styles: ['normal'] }).def.annotations ?? {})).toEqual(['link'])
  })

  it('an empty annotations list allows none', () => {
    const none = f.richText({ annotations: {} })
    expect(none.def.annotations).toEqual({})
    const fresh = fromMarkdown(none, 'See [this](https://example.com).')
    expect(fresh.problems[0]?.message).toMatch(/no plain link annotation/)
  })

  it("a schema's own annotations replace the default", () => {
    const own = f.richText({ annotations: { internalLink: f.object({ target: f.reference('page') }) } })
    expect(Object.keys(own.def.annotations ?? {})).toEqual(['internalLink'])
  })
})

describe('what the converter cannot do', () => {
  it('whitespace at the edge of a bold span no longer corrupts the text or loses keys', () => {
    const stored: PortableText = [
      {
        _type: 'block',
        _key: 'a',
        style: 'normal',
        markDefs: [],
        children: [
          { _type: 'span', _key: 's1', text: 'Plans ', marks: ['strong'] },
          { _type: 'span', _key: 's2', text: 'start at ten.', marks: [] },
        ],
      },
      text('b', 'Second.'),
    ]
    const out = toMarkdown(body, stored)
    expect(out).toContain('**Plans** start at ten.')
    // Untouched, the block stays exactly as stored, bold space included.
    const same = write(out, stored)
    expect(same.patch).toEqual([])
    const w = write(out.replace('Second.', 'Second!'), stored)
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.value[0]).toBe(stored[0])
    expect(normalizeMarkWhitespace(stored)[1]).toBe(stored[1])
  })

  it('refuses a write when no key could be kept', () => {
    // A list item with a heading style does not survive Markdown.
    const stored: PortableText = [
      text('a', 'Odd', { style: 'h2', listItem: 'bullet', level: 1 }),
      text('b', 'Fine.'),
    ]
    const w = write(toMarkdown(body, stored).replace('Fine.', 'Changed.'), stored)
    expect(w.problems).toEqual([expect.objectContaining({ kind: 'identity' })])
    expect(w.problems[0]?.message).toMatch(/Patch single blocks/)
  })

  it('stored content Markdown cannot show only stops an edit to its own block', () => {
    const stored: PortableText = [
      {
        _type: 'block',
        _key: 'a',
        style: 'normal',
        markDefs: [],
        children: [
          { _type: 'span', _key: 's1', text: 'x', marks: [] },
          { _type: 'span', _key: 's2', text: '2', marks: ['sup'] },
        ],
      },
      text('b', 'Other.'),
    ]
    const out = toMarkdown(body, stored)
    const elsewhere = write(out.replace('Other.', 'Another.'), stored)
    expect(elsewhere.problems).toEqual([])
    expect(elsewhere.value[0]).toBe(stored[0])
    const inside = write(out.replace('x2', 'y2'), stored)
    expect(inside.problems).toEqual([expect.objectContaining({ kind: 'stored', block: 'a' })])
  })
})

describe('fresh values', () => {
  it('every parsed block, span and annotation has a _key, and the value passes validation', async () => {
    const { value, problems } = fromMarkdown(
      body,
      '## Hi\n\nSee [the **docs**](/docs) and *more*.\n\n1. one\n2. two\n\n> quoted\n',
    )
    expect(problems).toEqual([])
    const schema = defineSchema({
      types: [
        defineType({ name: 'page', fields: { body } }),
        defineType({ name: 'post', fields: { title: f.string() } }),
      ],
    })
    const result = await validateValue(schema, body, value, { level: 'complete' })
    expect(result.issues).toEqual([])
  })

  it('uses the key generator it is given', () => {
    let n = 0
    const { value } = fromMarkdown(body, 'One.\n\nTwo.', { generateKey: () => `key${++n}` })
    expect(value.map((b) => b._key).every((key) => /^key\d+$/.test(key))).toBe(true)
  })
})

describe('diffBlocks', () => {
  function rng(seed: number) {
    let state = seed
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296
      return state / 4294967296
    }
  }

  it('reproduces the target from random removes, inserts, edits and reorders', () => {
    const rand = rng(42)
    for (let run = 0; run < 2000; run++) {
      const n = Math.floor(rand() * 8)
      const before = Array.from({ length: n }, (_, i) => ({ _key: `b${i}`, text: `t${i}` }))
      let after = before
        .filter(() => rand() > 0.25)
        .map((b) => (rand() > 0.7 ? { ...b, text: `${b.text}!` } : b))
      after = after.sort(() => (rand() > 0.8 ? rand() - 0.5 : 0))
      const inserts = Math.floor(rand() * 3)
      for (let i = 0; i < inserts; i++)
        after.splice(Math.floor(rand() * (after.length + 1)), 0, { _key: `n${i}`, text: 'new' })
      const steps = diffBlocks(['body'], before, after)
      expect(applyPatchSteps({ body: before }, steps)).toEqual({ body: after })
      expect(steps.length).toBeLessThanOrEqual(before.length + after.length)
    }
  })
})
