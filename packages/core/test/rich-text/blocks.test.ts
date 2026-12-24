/**
 * Code blocks, images, tables and horizontal rules as Markdown (decision
 * review 2.9): the block definitions core ships, the mapping in both
 * directions, the keys an edit keeps, and what is still refused.
 */
import { describe, expect, it } from 'vitest'
import {
  type AnyField,
  applyPatchSteps,
  defineSchema,
  defineType,
  diffBlocks,
  f,
  markdownBlocks,
  markdownRichTable,
  type PortableText,
  type StoredDocument,
  validateValue,
} from '../../src/index.js'
import {
  documentToMarkdown,
  expandMarkdownSteps,
  fieldsFromMarkdown,
  fromMarkdown,
  markdownBlocksOf,
  reconcileMarkdown,
  toMarkdown,
} from '../../src/rich-text/markdown-entry.js'

const link = { link: f.object({ href: f.string().required() }) }
const body = f.richText({
  annotations: link,
  blocks: { ...markdownBlocks, table: markdownRichTable(), callToAction: f.object({ label: f.string() }) },
})
/** The blocks as core ships them: the table has plain text cells. */
const docs = f.richText({ annotations: link, blocks: markdownBlocks })
/** A field with none of the four blocks. */
const plain = f.richText({ annotations: link, blocks: { callToAction: f.object({ label: f.string() }) } })
const schema = defineSchema({ types: [defineType({ name: 'page', fields: { body, plain, docs } })] })

const text = (_key: string, value: string, extra: Record<string, unknown> = {}) => ({
  _type: 'block' as const,
  _key,
  style: 'normal',
  markDefs: [],
  children: [{ _type: 'span' as const, _key: `${_key}s`, text: value, marks: [] as string[] }],
  ...extra,
})
const cell = (_key: string, ...value: unknown[]) => ({ _type: 'cell', _key, value })
const row = (_key: string, ...cells: unknown[]) => ({ _type: 'row', _key, cells })

const prices = {
  _type: 'table',
  _key: 't1',
  headerRows: 1,
  alignment: ['left', 'right'],
  rows: [
    row('r1', cell('c11', text('p11', 'Plan')), cell('c12', text('p12', 'Price'))),
    row('r2', cell('c21', text('p21', 'Pro')), cell('c22', text('p22', '10'))),
    row('r3', cell('c31', text('p31', 'Free')), cell('c32', text('p32', '0'))),
  ],
}

const article = [
  text('k1', 'Install it first.'),
  { _type: 'code', _key: 'k2', language: 'sh', code: 'pnpm add @vandracms/core\n\npnpm vandra dev' },
  { _type: 'image', _key: 'k3', src: 'https://example.com/studio.png', alt: 'The Studio', title: 'Home' },
  { _type: 'horizontalRule', _key: 'k4' },
  prices,
  { _type: 'callToAction', _key: 'k6', label: 'Start now' },
  text('k7', 'That is all.'),
] as unknown as PortableText

const md = toMarkdown(body, article)
const write = (markdown: string, stored: PortableText = article, field: AnyField = body) => {
  const result = reconcileMarkdown(field, stored, markdown)
  return { ...result, patch: diffBlocks(['body'], stored, result.value) }
}
const messages = (problems: { message: string }[]) => problems.map((problem) => problem.message).join('\n')

describe('the block definitions', () => {
  it('are found by the mapping, and only where a field declares them', () => {
    expect(markdownBlocksOf(body)).toEqual({ code: true, image: true, table: 'rich', horizontalRule: true })
    expect(markdownBlocksOf(docs).table).toBe('plain')
    expect(markdownBlocksOf(plain)).toEqual({
      code: false,
      image: false,
      table: false,
      horizontalRule: false,
    })
  })

  it('accept what Markdown parses to', async () => {
    const source = [
      'Install it first.',
      '',
      '```sh',
      'pnpm add @vandracms/core',
      '```',
      '',
      '![The Studio](https://example.com/studio.png "Home")',
      '',
      '---',
      '',
      '| Plan | Price |',
      '| :--- | ---: |',
      '| **Pro** | [10](/pricing) |',
      '| Free | 0 |',
    ].join('\n')
    const { value, problems } = fromMarkdown(body, source)
    expect(problems).toEqual([])
    expect(value.map((block) => block._type)).toEqual(['block', 'code', 'image', 'horizontalRule', 'table'])
    expect(value[1]).toMatchObject({ language: 'sh', code: 'pnpm add @vandracms/core' })
    expect(value[2]).toMatchObject({
      src: 'https://example.com/studio.png',
      alt: 'The Studio',
      title: 'Home',
    })
    expect(Object.keys(value[3]!).sort()).toEqual(['_key', '_type'])
    expect(value[4]).toMatchObject({ headerRows: 1, alignment: ['left', 'right'] })
    const rows = (value[4] as unknown as typeof prices).rows
    expect(rows.map((r) => [r._type, r.cells.length])).toEqual([
      ['row', 2],
      ['row', 2],
      ['row', 2],
    ])
    const result = await validateValue(schema, body, value, { level: 'complete' })
    expect(result.issues).toEqual([])
    // What comes out reads back as the same thing.
    expect(toMarkdown(body, fromMarkdown(body, toMarkdown(body, value)).value)).toBe(toMarkdown(body, value))
  })

  it('validate the stored article used below', async () => {
    expect((await validateValue(schema, body, article, { level: 'complete' })).issues).toEqual([])
  })
})

describe('Markdown out', () => {
  it('writes each of the four in its own syntax, and other custom blocks in fences', () => {
    expect(md).toBe(
      [
        'Install it first.',
        '',
        '```sh',
        'pnpm add @vandracms/core',
        '',
        'pnpm vandra dev',
        '```',
        '',
        '![The Studio](https://example.com/studio.png "Home")',
        '',
        '---',
        '',
        '| Plan | Price |',
        '| :--- | ---: |',
        '| Pro | 10 |',
        '| Free | 0 |',
        '',
        '```json:object',
        '{',
        '  "_type": "callToAction",',
        '  "_key": "k6",',
        '  "label": "Start now"',
        '}',
        '```',
        '',
        'That is all.',
      ].join('\n'),
    )
  })

  it('writes a table with no aligned column without the alignment list', () => {
    const { value } = fromMarkdown(body, '| A |\n| --- |\n| B |')
    expect(value[0]).not.toHaveProperty('alignment')
    expect(value[0]).toMatchObject({ headerRows: 1 })
    const none = [{ ...prices, alignment: ['none', 'none'] }] as unknown as PortableText
    expect(toMarkdown(body, none)).toContain('| --- | --- |')
  })

  it('writes a table without a header with an empty one, and reads it back so', () => {
    const stored = [{ ...prices, headerRows: 0 }] as unknown as PortableText
    const out = toMarkdown(body, stored)
    expect(out.startsWith('|  |  |\n| :--- | ---: |\n| Plan | Price |')).toBe(true)
    expect(fromMarkdown(body, out).value[0]).toMatchObject({ headerRows: 0 })
  })
})

describe('Markdown in, with key reconciliation', () => {
  it('an unchanged round trip is an empty patch and returns the stored blocks themselves', () => {
    const w = write(md)
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([])
    for (const [at, block] of w.value.entries()) expect(block).toBe(article[at])
  })

  it('editing code is one set on the code block, which keeps its key', () => {
    const w = write(md.replace('pnpm vandra dev', 'pnpm vandra dev --open'))
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([
      {
        set: {
          path: ['body', { _key: 'k2' }],
          value: {
            _type: 'code',
            _key: 'k2',
            language: 'sh',
            code: 'pnpm add @vandracms/core\n\npnpm vandra dev --open',
          },
          expect: article[1],
        },
      },
    ])
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('changing the language of a fence is a change to the same block', () => {
    const w = write(md.replace('```sh', '```bash'))
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ set: { path: ['body', { _key: 'k2' }], value: { language: 'bash' } } })
  })

  it('editing an image keeps its key, and a field Markdown does not show', () => {
    const captioned = f.richText({
      blocks: {
        image: f.object({ src: f.string().required(), alt: f.string(), caption: f.string() }),
      },
    })
    const stored = [
      text('a', 'Look.'),
      { _type: 'image', _key: 'i', src: '/a.png', alt: 'One', caption: 'Kept' },
    ] as unknown as PortableText
    const out = toMarkdown(captioned, stored)
    expect(out).toBe('Look.\n\n![One](/a.png)')
    const w = write(out.replace('One', 'Two'), stored, captioned)
    expect(w.problems).toEqual([])
    expect(w.value[1]).toEqual({ _type: 'image', _key: 'i', src: '/a.png', alt: 'Two', caption: 'Kept' })
    expect(w.patch).toHaveLength(1)
  })

  it('editing a cell is one set on the table, and the rows it did not touch keep every key', () => {
    const w = write(md.replace('| Free | 0 |', '| Free | 1 |'))
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ set: { path: ['body', { _key: 't1' }], expect: prices } })
    const table = w.value[4] as unknown as typeof prices
    expect(table._key).toBe('t1')
    expect(table.alignment).toEqual(['left', 'right'])
    expect(table.rows.slice(0, 2)).toEqual(prices.rows.slice(0, 2))
    expect(table.rows[2]).toMatchObject({ cells: [{ value: [{ children: [{ text: 'Free' }] }] }, {}] })
    expect(JSON.stringify(table.rows[2])).toContain('"text":"1"')
  })

  it('adding a row keeps the keys of the rows that were there', () => {
    const w = write(md.replace('| Free | 0 |', '| Free | 0 |\n| Team | 40 |'))
    expect(w.problems).toEqual([])
    const table = w.value[4] as unknown as typeof prices
    expect(table.rows).toHaveLength(4)
    expect(table.rows.slice(0, 3)).toEqual(prices.rows)
  })

  it('keeps header rows beyond the first, which Markdown cannot show, through an edit', () => {
    const stored = [{ ...prices, headerRows: 2 }] as unknown as PortableText
    const w = write(toMarkdown(body, stored).replace('| Free | 0 |', '| Free | 1 |'), stored)
    expect(w.problems).toEqual([])
    expect(w.value[0]).toMatchObject({ _key: 't1', headerRows: 2 })
  })

  it('adding and removing a rule are one insert and one remove', () => {
    const added = write(md.replace('\n\nThat is all.', '\n\n---\n\nThat is all.'))
    expect(added.problems).toEqual([])
    expect(added.patch).toHaveLength(1)
    expect(added.patch[0]).toMatchObject({
      insert: { path: ['body'], after: 'k6', value: { _type: 'horizontalRule' } },
    })

    const removed = write(md.replace('\n\n---\n', '\n'))
    expect(removed.problems).toEqual([])
    expect(removed.patch).toEqual([{ remove: { path: ['body'], key: 'k4', expect: article[3] } }])
  })

  it('moving a code block is a move, not a remove and an insert', () => {
    const stored = [
      { _type: 'code', _key: 'c1', language: 'ts', code: 'one()' },
      text('a', 'Then:'),
      { _type: 'code', _key: 'c2', language: 'ts', code: 'two()' },
    ] as unknown as PortableText
    const w = write('```ts\ntwo()\n```\n\nThen:\n\n```ts\none()\n```\n', stored)
    expect(w.problems).toEqual([])
    expect(w.value.map((block) => block._key)).toEqual(['c2', 'a', 'c1'])
    expect(w.patch.every((step) => 'move' in step)).toBe(true)
    expect(applyPatchSteps({ body: stored }, w.patch)).toEqual({ body: w.value })
  })

  it('keeps code that holds fences and trailing space exactly', () => {
    const code = '```js\nx\n```\n\n  indented  \n'
    const stored = [
      { _type: 'code', _key: 'c', language: 'md', code },
      text('a', 'Hi'),
    ] as unknown as PortableText
    const out = toMarkdown(body, stored)
    expect(fromMarkdown(body, out).value[0]).toMatchObject({ language: 'md', code })
    const w = write(out.replace('Hi', 'Ho'), stored)
    expect(w.problems).toEqual([])
    expect(w.value[0]).toBe(stored[0])
  })
})

describe('the table with plain text cells', () => {
  const stored = [
    text('a', 'The commands:'),
    {
      _type: 'table',
      _key: 't',
      rows: [
        { _key: 'r1', cells: ['Command', 'What it does'] },
        { _key: 'r2', cells: ['`vandra dev`', 'Starts the Studio | and the API'] },
        { _key: 'r3', cells: ['`vandra check`', 'Checks a_b and *every* file, with `--fix` to repair'] },
        { _key: 'r4', cells: ['', "it's 5 ` 6"] },
      ],
    },
  ] as unknown as PortableText
  const out = toMarkdown(docs, stored)

  it('is written as a table, with the first row as the header', async () => {
    expect((await validateValue(schema, docs, stored, { level: 'complete' })).issues).toEqual([])
    expect(out.split('\n').slice(2, 5)).toEqual([
      '| Command | What it does |',
      '| --- | --- |',
      '| `vandra dev` | Starts the Studio \\| and the API |',
    ])
  })

  it('reads back as the same strings, whatever they hold', () => {
    const { value, problems } = fromMarkdown(docs, out)
    expect(problems).toEqual([])
    const table = value[1] as unknown as { rows: { _key: string; cells: string[] }[] }
    expect(table.rows.map((r) => r.cells)).toEqual(
      (stored[1] as unknown as typeof table).rows.map((r) => r.cells),
    )
    expect(table.rows.every((r) => typeof r._key === 'string' && r._key.length > 0)).toBe(true)
    expect(Object.keys(value[1]!).sort()).toEqual(['_key', '_type', 'rows'])
  })

  it('an unchanged round trip returns the stored table itself', () => {
    const w = write(out, stored, docs)
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([])
    expect(w.value[1]).toBe(stored[1])
    expect(write(out.replace('The commands', 'All commands'), stored, docs).value[1]).toBe(stored[1])
  })

  it('editing a cell is one set on the table, and the other rows keep their keys and text', () => {
    const w = write(out.replace('Starts the Studio', 'Runs the Studio'), stored, docs)
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ set: { path: ['body', { _key: 't' }], expect: stored[1] } })
    const before = (stored[1] as unknown as { rows: { _key: string; cells: string[] }[] }).rows
    const after = (w.value[1] as unknown as { rows: { _key: string; cells: string[] }[] }).rows
    expect(after.map((r) => r._key)).toEqual(['r1', 'r2', 'r3', 'r4'])
    expect(after[1]!.cells).toEqual(['`vandra dev`', 'Runs the Studio | and the API'])
    expect([after[0], after[2], after[3]]).toEqual([before[0], before[2], before[3]])
  })

  it('adding a row keeps the keys of the rows that were there', () => {
    const w = write(`${out}\n| \`vandra build\` | Builds |`, stored, docs)
    expect(w.problems).toEqual([])
    const after = (w.value[1] as unknown as { rows: { _key: string; cells: string[] }[] }).rows
    expect(after.slice(0, 4).map((r) => r._key)).toEqual(['r1', 'r2', 'r3', 'r4'])
    expect(after[4]!.cells).toEqual(['`vandra build`', 'Builds'])
    expect(new Set(after.map((r) => r._key)).size).toBe(5)
  })

  it.each([
    ['bold text', '| A |\n| --- |\n| **b** |', /formatted/],
    ['a link', '| A |\n| --- |\n| [b](/c) |', /link/],
    ['an image', '| A |\n| --- |\n| ![b](/c.png) |', /image/],
    ['an empty header', '|  |\n| --- |\n| b |', /header/],
    ['code that holds a backtick', '| A |\n| --- |\n| `` a`b `` |', /backtick/],
  ])('refuses %s in a cell', (_name, source, pattern) => {
    const { problems } = fromMarkdown(docs, source)
    expect(problems.length).toBeGreaterThan(0)
    expect(messages(problems)).toMatch(pattern)
    expect(reconcileMarkdown(docs, stored, `${out}\n\n${source}`).problems.length).toBeGreaterThan(0)
  })

  it('goes in a fence when the stored value is not rows of strings', () => {
    const odd = [
      { _type: 'table', _key: 't', rows: [{ _key: 'r', cells: [1, 2] }] },
    ] as unknown as PortableText
    expect(toMarkdown(docs, odd)).toContain('```json:object')
  })
})

describe('what has no Markdown form goes in a fence instead of breaking the field', () => {
  it('a table with no rows', () => {
    const stored = [
      text('a', 'Hi'),
      { _type: 'table', _key: 't', headerRows: 0, rows: [] },
    ] as unknown as PortableText
    const out = toMarkdown(body, stored)
    expect(out).toContain('```json:object')
    const w = write(out.replace('Hi', 'Ho'), stored)
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.value[1]).toBe(stored[1])
  })

  it('an image whose src cannot stand in a Markdown image', () => {
    const stored = [
      { _type: 'image', _key: 'i', src: '/my photo (1).png', alt: 'One' },
      text('a', 'Hi'),
    ] as unknown as PortableText
    const out = toMarkdown(body, stored)
    expect(out).toContain('"src": "/my photo (1).png"')
    const w = write(out.replace('Hi', 'Ho'), stored)
    expect(w.problems).toEqual([])
    expect(w.value[0]).toBe(stored[0])
    expect(w.patch).toHaveLength(1)
  })
})

describe('what is still refused', () => {
  it.each([
    ['a code block', '```ts\nconst a = 1\n```', /code/i],
    ['an image', '![A chart](/chart.png)', /image/i],
    ['a table', '| A | B |\n| --- | --- |\n| 1 | 2 |', /table/i],
    ['a horizontal rule', 'Above\n\n---\n\nBelow', /rule|break/i],
  ])('%s in a field that does not declare its block', (_name, source, pattern) => {
    const fresh = fromMarkdown(plain, source)
    expect(fresh.problems.length).toBeGreaterThan(0)
    expect(fresh.problems.every((problem) => problem.kind === 'markdown')).toBe(true)
    expect(messages(fresh.problems)).toMatch(pattern)

    const stored = [text('a', 'Hi')] as PortableText
    const edit = reconcileMarkdown(plain, stored, `Hi\n\n${source}`)
    expect(edit.problems.length).toBeGreaterThan(0)
  })

  it('an image in the middle of a sentence, which would split the paragraph', () => {
    const { problems } = fromMarkdown(body, 'See ![the chart](/chart.png) for more.')
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ kind: 'markdown', line: 1 })
  })

  it('the syntax, when a block has the name and not the shape', () => {
    const own = f.richText({ blocks: { code: f.object({ snippet: f.reference('page') }) } })
    expect(markdownBlocksOf(own).code).toBe(false)
    const stored = [{ _type: 'code', _key: 'c', snippet: { _ref: 'x' } }] as unknown as PortableText
    expect(toMarkdown(own, stored)).toContain('```json:object')
    expect(reconcileMarkdown(own, stored, toMarkdown(own, stored)).value[0]).toBe(stored[0])
    expect(fromMarkdown(own, '```ts\nx\n```').problems.length).toBeGreaterThan(0)
  })

  it('a language on a code block that has no language field', () => {
    const bare = f.richText({ blocks: { code: f.object({ code: f.string() }) } })
    expect(fromMarkdown(bare, '```\nx\n```').problems).toEqual([])
    expect(messages(fromMarkdown(bare, '```ts\nx\n```').problems)).toMatch(/language/)
  })

  it('a header or aligned columns on a table that has no field for them', () => {
    const bare = f.richText({
      blocks: {
        table: f.object({
          rows: f.array(
            f.union({
              row: f.object({
                cells: f.array(f.union({ cell: f.object({ value: f.richText({ styles: ['normal'] }) }) })),
              }),
            }),
          ),
        }),
      },
    })
    const ok = fromMarkdown(bare, '|  |  |\n| --- | --- |\n| 1 | 2 |')
    expect(ok.problems).toEqual([])
    expect(ok.value[0]).not.toHaveProperty('headerRows')
    expect(messages(fromMarkdown(bare, '| A | B |\n| --- | --- |\n| 1 | 2 |').problems)).toMatch(/headerRows/)
    expect(messages(fromMarkdown(bare, '|  |  |\n| :-- | --: |\n| 1 | 2 |').problems)).toMatch(/alignment/)
  })

  it('cell content the cell field does not allow, by validation', async () => {
    const { value, problems } = fromMarkdown(body, '| A |\n| --- |\n| ![i](/z.png) |')
    // The converter puts an image block in the cell. The default cell has no such block.
    expect(problems).toEqual([])
    const result = await validateValue(schema, body, value, { level: 'structural' })
    expect(result.ok).toBe(false)
    expect(result.issues[0]).toMatchObject({ rule: 'rich_text' })

    const withImages = f.richText({
      blocks: {
        ...markdownBlocks,
        table: markdownRichTable(
          f.richText({ styles: ['normal'], lists: [], blocks: { image: markdownBlocks.image } }),
        ),
      },
    })
    const again = fromMarkdown(withImages, '| A |\n| --- |\n| ![i](/z.png) |')
    expect((await validateValue(schema, withImages, again.value, { level: 'structural' })).issues).toEqual([])
  })

  it('a change to a table whose cell holds a decorator Markdown cannot write', () => {
    const sup = f.richText({
      decorators: ['strong', 'sup'],
      blocks: { table: markdownRichTable(f.richText({ styles: ['normal'], decorators: ['strong', 'sup'] })) },
    })
    const stored = [
      text('a', 'Hi'),
      {
        _type: 'table',
        _key: 't',
        headerRows: 1,
        rows: [
          row('r1', cell('c1', text('p1', 'Area'))),
          row(
            'r2',
            cell('c2', {
              ...text('p2', 'm2'),
              children: [{ _type: 'span', _key: 's', text: 'm2', marks: ['sup'] }],
            }),
          ),
        ],
      },
    ] as unknown as PortableText
    const out = toMarkdown(sup, stored)
    // Another block can still be edited, and the table comes back as stored.
    const other = write(out.replace('Hi', 'Ho'), stored, sup)
    expect(other.problems).toEqual([])
    expect(other.value[1]).toBe(stored[1])
    // An edit to the cell itself either keeps the decorator or is refused. It is never lost unseen.
    const same = write(out.replace('m2', 'm3'), stored, sup)
    const kept = JSON.stringify(same.value[1]).includes('"sup"')
    expect(kept || same.problems.some((problem) => problem.kind === 'stored')).toBe(true)
  })
})

describe('documents and patches', () => {
  const doc = {
    _id: 'p1',
    _type: 'page',
    _rev: 'r1',
    _createdAt: '2026-01-01T00:00:00.000Z',
    _updatedAt: '2026-01-01T00:00:00.000Z',
    _updatedBy: 'seed',
    body: article,
  } as StoredDocument

  it('a document reads as Markdown and a new one is parsed from it', () => {
    expect(documentToMarkdown(schema, doc).body).toBe(md)
    const fields = fieldsFromMarkdown(schema, 'page', { body: md })
    expect((fields.body as PortableText).map((block) => block._type)).toEqual(article.map((b) => b._type))
  })

  it('a whole field given as Markdown becomes block steps with expect', () => {
    const { steps, reconciled } = expandMarkdownSteps(schema, doc, [
      { set: { path: ['body'], value: md.replace('pnpm vandra dev', 'pnpm dev') } },
    ])
    expect(reconciled).toBe(true)
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({ set: { path: ['body', { _key: 'k2' }], expect: article[1] } })
  })

  it('one code block is replaced by its key with a fence', () => {
    const { steps } = expandMarkdownSteps(schema, doc, [
      { set: { path: ['body', { _key: 'k2' }], value: '```ts\nconst a = 1\n```' } },
    ])
    expect(steps).toEqual([
      {
        set: {
          path: ['body', { _key: 'k2' }],
          value: { _type: 'code', _key: 'k2', language: 'ts', code: 'const a = 1' },
          expect: article[1],
        },
      },
    ])
  })

  it('a table and a rule are inserted as Markdown at an anchor', () => {
    const { steps } = expandMarkdownSteps(schema, doc, [
      { insert: { path: ['body'], after: 'k1', value: '---\n\n| A |\n| --- |\n| B |' } },
    ])
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ insert: { after: 'k1', value: { _type: 'horizontalRule' } } })
    expect(steps[1]).toMatchObject({ insert: { value: { _type: 'table', headerRows: 1 } } })
    const next = applyPatchSteps(doc, steps)
    expect((next.body as PortableText).map((block) => block._type).slice(0, 3)).toEqual([
      'block',
      'horizontalRule',
      'table',
    ])
  })

  it('refuses a fence in a field without a code block, naming the field', () => {
    expect(() => fieldsFromMarkdown(schema, 'page', { plain: '```ts\nx\n```' })).toThrowError(
      expect.objectContaining({ code: 'validation', path: ['plain'] }),
    )
  })
})
