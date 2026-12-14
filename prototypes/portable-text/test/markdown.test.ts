import type { PortableText } from '@vandra/core'
import { applyPatchSteps } from '@vandra/core'
import { describe, expect, it } from 'vitest'
import { article, body, parseMarkdown, readMarkdown, toCompiledSchema, writeMarkdown } from '../src/index.js'

const keysEverywhere = (value: PortableText) =>
  value.every((b) => {
    if (typeof b._key !== 'string' || b._key === '') return false
    if (b._type !== 'block') return true
    const block = b as { children: { _key?: string }[]; markDefs?: { _key?: string }[] }
    return (
      block.children.every((c) => typeof c._key === 'string') &&
      (block.markDefs ?? []).every((m) => typeof m._key === 'string')
    )
  })

describe('schema mapping', () => {
  it('compiles a Vandra richText field into the shared Portable Text schema', () => {
    const schema = toCompiledSchema(body)
    expect(schema.styles.map((s) => s.name)).toEqual(['normal', 'h2', 'h3', 'blockquote'])
    expect(schema.annotations.map((a) => a.name)).toEqual(['link'])
    expect(schema.blockObjects.map((b) => [b.name, b.fields.map((f) => f.name)])).toEqual([
      ['callToAction', ['label', 'page']],
    ])
  })
})

describe('Markdown out', () => {
  it('writes text as Markdown and custom blocks as json:object fences', () => {
    const md = readMarkdown(body, article)
    expect(md).toContain('## Pricing')
    expect(md).toContain('[**full list**](/pricing)')
    expect(md).toContain('```json:object')
    expect(md).toContain('"_type": "callToAction"')
    expect(md).toContain('- No card needed')
  })
})

describe('Markdown in, with key reconciliation', () => {
  const md = readMarkdown(body, article)

  it('an unchanged round trip is an empty patch', () => {
    const w = writeMarkdown(body, ['body'], article, md)
    expect(w.problems).toEqual([])
    expect(w.patch).toEqual([])
    expect(w.value).toEqual(article)
  })

  it('changing one sentence is a one-block change', () => {
    const w = writeMarkdown(
      body,
      ['body'],
      article,
      md.replace('Questions? Write to us.', 'Questions? Call us.'),
    )
    expect(w.problems).toEqual([])
    expect(w.value.map((b) => b._key)).toEqual(article.map((b) => b._key))
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ set: { path: ['body', { _key: 'k6' }] } })
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('editing inside a linked sentence keeps the block, span and link keys', () => {
    const w = writeMarkdown(body, ['body'], article, md.replace('before you choose.', 'before choosing.'))
    expect(w.patch).toHaveLength(1)
    const k2 = w.value[1] as { children: { _key: string; text: string }[]; markDefs: { _key: string }[] }
    expect(k2.markDefs.map((m) => m._key)).toEqual(['m1'])
    expect(k2.children.map((c) => c._key)).toEqual(['s1', 's2', 's3'])
  })

  it('adding a paragraph is one insert, and the custom block keeps its key', () => {
    const w = writeMarkdown(
      body,
      ['body'],
      article,
      md.replace('## Pricing\n', '## Pricing\n\nPrices include VAT.\n'),
    )
    expect(w.problems).toEqual([])
    expect(w.patch).toHaveLength(1)
    expect(w.patch[0]).toMatchObject({ insert: { path: ['body'], after: 'k1' } })
    expect(w.value.find((b) => b._type === 'callToAction')?._key).toBe('k3')
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('deleting a list item is one remove', () => {
    const w = writeMarkdown(body, ['body'], article, md.replace('- Cancel any time\n', ''))
    expect(w.patch).toEqual([{ remove: { path: ['body'], key: 'k5' } }])
  })

  it('moving a paragraph keeps its key and is one move', () => {
    const paras = md.split('\n\n')
    const last = paras.pop() as string
    const moved = [paras[0], last.trimEnd(), ...paras.slice(1)].join('\n\n')
    const w = writeMarkdown(body, ['body'], article, moved)
    expect(new Set(w.value.map((b) => b._key))).toEqual(new Set(article.map((b) => b._key)))
    expect(w.patch.filter((s) => 'move' in s)).toHaveLength(1)
    expect(applyPatchSteps({ body: article }, w.patch)).toEqual({ body: w.value })
  })

  it('reports Markdown the field does not allow', () => {
    const w = writeMarkdown(body, ['body'], article, `${md}\n#### Too deep\n`)
    expect(w.problems.length).toBeGreaterThan(0)
  })

  it('reports a custom block type the field does not declare', () => {
    const fence = '```json:object\n{"_type": "video", "url": "https://example.com/v"}\n```'
    const w = writeMarkdown(body, ['body'], article, `${md}\n${fence}\n`)
    expect(w.problems.join('\n')).toMatch(/video/)
  })

  it('every parsed block, span and mark definition has a _key', () => {
    const value = parseMarkdown(body, '## Hi\n\nSee [the **docs**](/docs) and *more*.\n\n1. one\n2. two\n')
    expect(keysEverywhere(value)).toBe(true)
  })
})

describe('whitespace inside decorated spans', () => {
  const stored: PortableText = [
    {
      _type: 'block',
      _key: 'a',
      style: 'normal',
      markDefs: [],
      children: [
        { _type: 'span', _key: 's1', text: 'Plans ', marks: ['strong'] },
        { _type: 'span', _key: 's2', text: 'start at ten euros.', marks: [] },
      ],
    },
    {
      _type: 'block',
      _key: 'b',
      style: 'normal',
      markDefs: [],
      children: [{ _type: 'span', _key: 's1', text: 'Other', marks: [] }],
    },
  ]

  it('is written as valid emphasis', () => {
    expect(readMarkdown(body, stored)).toBe('**Plans** start at ten euros.\n\nOther')
  })

  it('does not stop key matching, and only the touched blocks change', () => {
    const w = writeMarkdown(body, ['body'], stored, readMarkdown(body, stored).replace('Other', 'Others'))
    expect(w.problems).toEqual([])
    expect(w.keyMatching).toBe('performed')
    expect(w.value.map((b) => b._key)).toEqual(['a', 'b'])
    // Block `a` changes too: the space loses its bold.
    expect(w.patch.map((s) => ('set' in s ? s.set.path.at(-1) : s))).toEqual([{ _key: 'a' }, { _key: 'b' }])
  })

  it('a write that cannot keep keys is refused rather than rewriting the field', () => {
    const headingInList: PortableText = [
      {
        _type: 'block',
        _key: 'a',
        style: 'h3',
        listItem: 'bullet',
        level: 1,
        markDefs: [],
        children: [{ _type: 'span', _key: 's', text: 'Hi', marks: [] }],
      },
    ]
    const w = writeMarkdown(body, ['body'], headingInList, readMarkdown(body, headingInList))
    expect(w.keyMatching).toBe('skipped')
    expect(w.problems.join()).toMatch(/Block identity could not be kept/)
  })
})
