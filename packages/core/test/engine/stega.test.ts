import { describe, expect, it } from 'vitest'
import {
  checkQuery,
  createQueryEngine,
  hasStega,
  type Query,
  stegaClean,
  stegaEncode,
  stegaMarker,
  stegaSources,
} from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { testAssets, testStore } from './fixtures.js'

describe('the marker', () => {
  it('reads back what was written, and is made of tag characters', () => {
    const source = {
      id: 'hëllo',
      type: 'post',
      path: ['body', { _key: 'b1' }, 'children', { _key: 's1' }, 'text'],
    }
    const marked = stegaEncode('Read ', source)
    expect(marked.startsWith('Read ')).toBe(true)
    expect(marked.slice(5)).toMatch(/^[\u{E0000}-\u{E007F}]+$/u)
    expect(hasStega(marked)).toBe(true)
    expect(stegaSources(`${marked} and ${stegaEncode('x', { id: 'a', type: 't', path: ['f'] })}`)).toEqual([
      source,
      { id: 'a', type: 't', path: ['f'] },
    ])
    expect(stegaClean({ a: [marked], b: 1 })).toEqual({ a: ['Read '], b: 1 })
  })

  it('is written once, and markers that cannot be read are skipped', () => {
    const source = { id: 'a', type: 't', path: ['f'] }
    expect(stegaEncode(stegaEncode('x', source), source)).toBe(stegaEncode('x', source))
    const broken = stegaMarker(source).replace(String.fromCodePoint(0xe0000 + '{'.charCodeAt(0)), '')
    expect(stegaSources(`x${broken}`)).toEqual([])
    expect(hasStega('plain')).toBe(false)
  })
})

describe('stega in a query', () => {
  const engine = createQueryEngine({ schema, store: testStore(), assets: testAssets() })
  const run = async (query: Query) => (await engine.execute(checkQuery(schema, query))).items as any[]

  it('is accepted only as a flag', () => {
    expect(checkQuery(schema, { from: 'post', stega: true }).stega).toBe(true)
    expect(() => checkQuery(schema, { from: 'post', stega: 'yes' })).toThrow(/stega/)
  })

  it('marks the strings people write with their document and path', async () => {
    const [row] = await run({
      from: 'post',
      where: { _id: 'hello' },
      select: {
        title: true,
        slug: true,
        status: true,
        publishedAt: true,
        tags: true,
        seo: true,
        author: { name: true },
        body: { '*': true },
      },
      stega: true,
    })
    expect(stegaSources(row.title)).toEqual([{ id: 'hello', type: 'post', path: ['title'] }])
    // A unique string, an enum, a date and a list without keys are left as they are.
    expect(row.slug).toBe('hello')
    expect(row.status).toBe('done')
    expect(row.publishedAt).toBe('2026-01-10T09:00:00.000Z')
    // A field type from a plugin is an object here; its own plain strings are marked.
    expect(stegaSources(row.seo.title)).toEqual([{ id: 'hello', type: 'post', path: ['seo', 'title'] }])
    // A referenced document is the source of its own fields.
    expect(stegaSources(row.author.name)).toEqual([{ id: 'ada', type: 'person', path: ['name'] }])
    const [text, cta] = row.body
    expect(stegaSources(text.children[1].text)).toEqual([
      { id: 'hello', type: 'post', path: ['body', { _key: 'b1' }, 'children', { _key: 's2' }, 'text'] },
    ])
    // Annotations hold attributes such as addresses, and are left alone.
    expect(text.markDefs[1].href).toBe('https://example.com')
    expect(stegaSources(cta.label)).toEqual([
      { id: 'hello', type: 'post', path: ['body', { _key: 'b2' }, 'label'] },
    ])
    expect(stegaClean(row.title)).toBe('Hello, world')
  })

  it('names the locale of a localised field', async () => {
    const [row] = await run({
      from: 'page',
      select: { title: true },
      locale: { code: 'de' },
      stega: true,
      limit: 1,
    })
    const [source] = stegaSources(row.title)
    expect(source?.path[0]).toBe('title')
    expect(['de', 'en']).toContain(source?.path[1])
  })

  it('marks nothing without the flag', async () => {
    const [row] = await run({ from: 'post', where: { _id: 'hello' }, select: { title: true } })
    expect(hasStega(row.title)).toBe(false)
  })
})
