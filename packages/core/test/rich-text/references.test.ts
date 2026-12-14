/**
 * References and assets inside rich text (spec sections 03 and 09): found,
 * checked and resolved exactly as at the top level of a document, whether
 * the content arrived as Portable Text or as Markdown.
 */
import { describe, expect, it } from 'vitest'
import {
  collectReferences,
  createQueryEngine,
  defineSchema,
  defineType,
  f,
  type PortableText,
  type Query,
  storeLookups,
  validateDocument,
} from '../../src/index.js'
import {
  documentToMarkdown,
  expandMarkdownSteps,
  fieldsFromMarkdown,
} from '../../src/rich-text/markdown-entry.js'
import { doc, testAssets, testStore } from '../engine/fixtures.js'

const figure = f.object({
  image: f.asset({ fields: { caption: f.string() } }).required(),
  credit: f.string(),
})
const body = () =>
  f.richText({
    styles: ['normal', 'h2'],
    annotations: {
      link: f.object({ href: f.string().required() }),
      internalLink: f.object({ target: f.reference('page').required() }),
      download: f.object({ file: f.asset().required() }),
      aside: f.object({ source: f.reference('page').weak() }),
    },
    blocks: {
      figure,
      related: f.object({ pages: f.array(f.reference('page')) }),
      note: f.object({
        text: f.richText({ annotations: { internalLink: f.object({ target: f.reference('page') }) } }),
      }),
    },
  })

const schema = defineSchema({
  locales: ['en', 'sv'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'page',
      fields: {
        title: f.string(),
        body: body(),
        intro: body().localized(),
        sections: f.array(f.object({ heading: f.string(), text: body() })),
      },
    }),
  ],
})

const span = (key: string, value: string, marks: string[] = []) => ({
  _type: 'span' as const,
  _key: key,
  text: value,
  marks,
})

const rich: PortableText = [
  {
    _type: 'block',
    _key: 'b1',
    style: 'normal',
    children: [
      span('s1', 'See '),
      span('s2', 'about', ['m1']),
      span('s3', ', '),
      span('s4', 'the file', ['m2']),
      span('s5', ' and '),
      span('s6', 'more', ['m3']),
    ],
    markDefs: [
      { _type: 'internalLink', _key: 'm1', target: { _ref: 'about' } },
      { _type: 'download', _key: 'm2', file: { _ref: 'pdf1' } },
      { _type: 'aside', _key: 'm3', source: { _ref: 'gone' } },
    ],
  },
  { _type: 'figure', _key: 'b2', image: { _ref: 'img1', caption: 'The team at work' }, credit: 'Jo' },
  {
    _type: 'related',
    _key: 'b3',
    pages: [
      { _key: 'r1', _ref: 'about' },
      { _key: 'r2', _ref: 'contact' },
    ],
  },
  {
    _type: 'note',
    _key: 'b4',
    text: [
      {
        _type: 'block',
        _key: 'n1',
        style: 'normal',
        children: [span('s1', 'nested', ['m1'])],
        markDefs: [{ _type: 'internalLink', _key: 'm1', target: { _ref: 'contact' } }],
      },
    ],
  },
]

const asset = (id: string, hash: string, mimeType: string, filename: string) =>
  doc(id, 'vandra.asset', { filename, mimeType, size: 10, hash: `sha256:${hash}`, alt: 'Stored alt' })
const documents = [
  asset('img1', 'aaa', 'image/jpeg', 'team.jpg'),
  asset('pdf1', 'bbb', 'application/pdf', 'guide.pdf'),
  doc('about', 'page', { title: 'About' }),
  doc('contact', 'page', { title: 'Contact' }),
  doc('home', 'page', { title: 'Home', body: rich }),
]

describe('tracking', () => {
  it('finds every reference and asset, at any depth, with weak ones marked', () => {
    expect(collectReferences(schema, documents[4]!)).toEqual([
      { id: 'about', weak: false, asset: false },
      { id: 'pdf1', weak: false, asset: true },
      { id: 'gone', weak: true, asset: false },
      { id: 'img1', weak: false, asset: true },
      { id: 'about', weak: false, asset: false },
      { id: 'contact', weak: false, asset: false },
      { id: 'contact', weak: false, asset: false },
    ])
  })

  it('checks that their targets exist, and that an asset field points at an asset', async () => {
    const store = testStore({ published: documents })
    const lookups = storeLookups(store)
    const ok = await validateDocument(schema, documents[4]!, { level: 'complete', lookups })
    expect(ok.issues).toEqual([])
    const broken = structuredClone(rich) as Array<Record<string, any>>
    broken[0]!.markDefs[0].target._ref = 'nowhere'
    broken[1]!.image._ref = 'about'
    broken[3]!.text[0].markDefs[0].target._ref = 'nope'
    const result = await validateDocument(
      schema,
      { ...documents[4]!, body: broken as never },
      { level: 'structural', lookups },
    )
    expect(result.issues.map((issue) => issue.path)).toEqual([
      ['body', { _key: 'b1' }, 'markDefs', { _key: 'm1' }, 'target'],
      ['body', { _key: 'b2' }, 'image'],
      ['body', { _key: 'b4' }, 'text', { _key: 'n1' }, 'markDefs', { _key: 'm1' }, 'target'],
    ])
  })

  it('finds the same references in content that arrived as Markdown', () => {
    const markdown = documentToMarkdown(schema, documents[4]!).body as unknown as string
    const fields = fieldsFromMarkdown(schema, 'page', { body: markdown })
    const again = { ...documents[4]!, body: fields.body as never }
    expect(collectReferences(schema, again)).toEqual(collectReferences(schema, documents[4]!))
  })
})

describe('resolving in queries', () => {
  const engine = createQueryEngine({
    schema,
    store: testStore({ published: documents }),
    assets: testAssets(),
  })
  const one = async (query: Omit<Query, 'from' | 'where'>) =>
    (await engine.execute({ from: 'page', where: { _id: 'home' }, ...query })).items[0] as { body: any }

  it('resolves assets in custom blocks and annotations, and leaves references as { _ref }', async () => {
    const { body: blocks } = await one({ select: { body: true } })
    expect(blocks[1]).toMatchObject({
      _type: 'figure',
      _key: 'b2',
      credit: 'Jo',
      image: {
        _ref: 'img1',
        url: 'https://assets.test/aaa.jpg',
        alt: 'Stored alt',
        caption: 'The team at work',
      },
    })
    expect(blocks[0].markDefs[0]).toEqual({ _type: 'internalLink', _key: 'm1', target: { _ref: 'about' } })
    expect(blocks[0].markDefs[1]).toMatchObject({
      file: { _ref: 'pdf1', url: 'https://assets.test/bbb.pdf' },
    })
    expect(blocks[0].children).toHaveLength(6)
  })

  it('expands the references a selection asks for, in blocks, lists and annotations', async () => {
    const { body: blocks } = await one({
      select: {
        body: {
          '*': true,
          internalLink: { '*': true, target: { title: true } },
          aside: { source: { title: true } },
          related: { pages: { title: true } },
        },
      },
    })
    expect(blocks[0].markDefs[0].target).toEqual({ title: 'About' })
    // A weak reference to a missing document resolves to null and breaks nothing.
    expect(blocks[0].markDefs[2]).toEqual({ _type: 'aside', _key: 'm3', source: null })
    expect(blocks[2].pages).toEqual([{ title: 'About' }, { title: 'Contact' }])
  })

  it('returns assets as stored for a raw query', async () => {
    const { body: blocks } = await one({ select: { body: true }, raw: true })
    expect(blocks[1].image).toEqual({ _ref: 'img1', caption: 'The team at work' })
  })

  it('as Markdown, keeps references and assets as stored so the text can be written back', async () => {
    const { body: markdown } = await one({ select: { body: true }, richText: 'markdown' })
    expect(markdown).toContain(`[about](annotation:internalLink '{"target":{"_ref":"about"}}')`)
    expect(markdown).toContain(`[the file](annotation:download '{"file":{"_ref":"pdf1"}}')`)
    expect(markdown).not.toContain('assets.test')
  })
})

describe('Markdown at any depth', () => {
  const page = doc('p', 'page', {
    title: 'P',
    intro: {
      en: [{ _type: 'block', _key: 'e1', style: 'normal', markDefs: [], children: [span('s1', 'Hello.')] }],
    },
    sections: [
      {
        _key: 'sec1',
        heading: 'One',
        text: [
          { _type: 'block', _key: 't1', style: 'normal', markDefs: [], children: [span('s1', 'First.')] },
        ],
      },
    ],
  })

  it('writes every rich text field out, per locale and inside lists', () => {
    const out = documentToMarkdown(schema, page) as Record<string, any>
    expect(out.intro).toEqual({ en: 'Hello.' })
    expect(out.sections).toEqual([{ _key: 'sec1', heading: 'One', text: 'First.' }])
    expect(out.title).toBe('P')
  })

  it('parses Markdown wherever the schema expects rich text', () => {
    const fields = fieldsFromMarkdown(schema, 'page', {
      title: '## not rich text',
      intro: { en: 'Hello.', sv: 'Hej.' },
      sections: [{ _key: 'a', heading: 'One', text: '## Heading\n\nText.' }],
      body: [{ _type: 'note', _key: 'n', text: 'Nested *Markdown*.' }],
    }) as Record<string, any>
    expect(fields.title).toBe('## not rich text')
    expect(fields.intro.sv).toMatchObject([{ _type: 'block', children: [{ text: 'Hej.' }] }])
    expect(fields.sections[0].text).toMatchObject([{ style: 'h2' }, { style: 'normal' }])
    expect(fields.body[0].text).toMatchObject([
      { children: [{ text: 'Nested ' }, { text: 'Markdown', marks: ['em'] }, { text: '.' }] },
    ])
  })

  it('reconciles a patch on one locale, inside a list item, and inside a set value', () => {
    const { steps, reconciled } = expandMarkdownSteps(schema, page, [
      { set: { path: ['intro', 'en'], value: 'Hello there.' } },
      { set: { path: ['intro', 'sv'], value: 'Hej.' } },
      { set: { path: ['sections', { _key: 'sec1' }, 'text'], value: 'First.\n\nSecond.' } },
      { insert: { path: ['sections'], value: { _key: 'sec2', heading: 'Two', text: 'New.' } } },
      { set: { path: ['title'], value: '## stays a string' } },
    ])
    expect(reconciled).toBe(true)
    expect(steps).toMatchObject([
      {
        set: {
          path: ['intro', 'en', { _key: 'e1' }],
          value: { _key: 'e1', children: [{ _key: 's1', text: 'Hello there.' }] },
        },
      },
      { set: { path: ['intro', 'sv'], value: [{ _type: 'block', children: [{ text: 'Hej.' }] }] } },
      {
        insert: {
          path: ['sections', { _key: 'sec1' }, 'text'],
          after: 't1',
          value: { children: [{ text: 'Second.' }] },
        },
      },
      { insert: { path: ['sections'], value: { _key: 'sec2', text: [{ _type: 'block' }] } } },
      { set: { path: ['title'], value: '## stays a string' } },
    ])
  })

  it('reads a later step against the result of the earlier ones', () => {
    const { steps } = expandMarkdownSteps(schema, page, [
      { set: { path: ['sections', { _key: 'sec1' }, 'text'], value: 'First.\n\nSecond.' } },
      { set: { path: ['sections', { _key: 'sec1' }, 'text'], value: 'First.\n\nSecond, edited.' } },
    ])
    expect(steps).toHaveLength(2)
    expect(steps[1]).toMatchObject({ set: { value: { children: [{ text: 'Second, edited.' }] } } })
  })
})
