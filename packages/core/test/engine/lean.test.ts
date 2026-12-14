import { describe, expect, it } from 'vitest'
import { LEFT_OUT, leanProjector } from '../../src/engine/lean.js'
import { createQueryEngine, type Query, type StoredDocument } from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { doc, published, type TestStore, testAssets, testStore } from './fixtures.js'

/** Counts the documents the engine reads back from the store one by one. */
function counting(store: TestStore): TestStore & { read: string[] } {
  const read: string[] = []
  const get = store.get.bind(store)
  store.get = async (ids, opts) => {
    read.push(...ids)
    return get(ids, opts)
  }
  return Object.assign(store, { read })
}

const hello = published.find((item) => item._id === 'hello')!
const about = published.find((item) => item._id === 'about')!

describe('what the lean index keeps', () => {
  const project = leanProjector(schema)

  it('keeps scalars, references and lists of them, and leaves out rich text and blocks', () => {
    const { doc: lean, cut } = project(hello)
    expect(lean).toEqual({
      _id: 'hello',
      _type: 'post',
      _rev: 'rev-hello',
      _createdAt: '2026-01-05T00:00:00.000Z',
      _updatedAt: '2026-01-02T00:00:00.000Z',
      _updatedBy: 'test',
      _locale: 'en',
      _translationKey: 'hello',
      title: 'Hello, world',
      slug: 'hello',
      publishedAt: '2026-01-10T09:00:00.000Z',
      status: 'done',
      rating: 5,
      featured: true,
      tags: ['intro', 'news'],
      author: { _ref: 'ada' },
      owner: { _ref: 'acme' },
      coAuthors: [{ _ref: 'grace', _key: 'c1' }],
      seo: { title: 'Hello SEO' },
      body: LEFT_OUT,
      blocks: LEFT_OUT,
    })
    expect(cut).toEqual(['body', 'blocks'])
  })

  it('keeps localised values by locale, and one use of an asset', () => {
    const { doc: lean, cut } = project(about)
    expect(lean.title).toEqual({ en: 'About', de: 'Über uns' })
    expect(lean.cover).toEqual(about.cover)
    expect(lean.blocks).toBe(LEFT_OUT)
    expect(cut).toEqual(['blocks'])
  })

  it('reports nothing left out for a document of scalars', () => {
    const { doc: lean, cut } = project(published.find((item) => item._id === 'second')!)
    expect(cut).toBeUndefined()
    expect(lean.title).toBe('Second post')
  })

  it('leaves the inline preview out of an asset document', () => {
    const { doc: lean, cut } = project(doc('img', 'vandra.asset', { filename: 'a.jpg', lqip: 'data:...' }))
    expect(lean.filename).toBe('a.jpg')
    expect(cut).toEqual(['lqip'])
  })

  it('does not grow with the size of rich text', () => {
    const body = Array.from({ length: 500 }, (_unused, at) => ({
      _type: 'block',
      _key: `k${at}`,
      children: [{ _type: 'span', _key: 's', text: 'x'.repeat(200), marks: [] }],
      markDefs: [],
    }))
    const small = JSON.stringify(project(doc('a', 'post', { title: 'T' })).doc).length
    const large = JSON.stringify(project(doc('a', 'post', { title: 'T', body })).doc).length
    expect(large - small).toBeLessThan(100)
  })
})

const QUERIES: Query[] = [
  { from: 'post' },
  { from: 'post', select: { title: true, body: true }, orderBy: [{ field: 'rating', direction: 'desc' }] },
  { from: 'post', where: { body: { exists: true } }, select: { title: true } },
  {
    from: 'post',
    where: { author: { name: { startsWith: 'Ada' } } },
    select: { '*': true, author: { '*': true } },
  },
  { from: 'page', select: { title: true, blocks: { '*': true }, cover: true } },
  { from: 'page', locale: { code: 'de' } },
  { from: 'page', perspective: 'draft' },
  { from: ['post', 'page'], select: { post: { title: true, blocks: true }, page: true }, count: true },
  {
    from: 'person',
    select: {
      name: true,
      photo: true,
      posts: { $referencedBy: { type: 'post', field: 'author', select: { title: true, body: true } } },
    },
  },
  { from: 'page', select: { featuredPost: { title: true, body: { '*': true } } } },
  { from: 'post', search: 'elsewhere' },
  { from: 'post', search: 'start' },
  { from: 'vandra.asset' },
]

describe('queries over the lean index', () => {
  it('return exactly what an index of whole documents returns', async () => {
    const lean = createQueryEngine({ schema, store: testStore(), assets: testAssets() })
    const whole = createQueryEngine({
      schema,
      store: testStore(),
      assets: testAssets(),
      index: { lean: false },
    })
    for (const query of QUERIES)
      expect(await lean.execute(query), JSON.stringify(query)).toEqual(await whole.execute(query))
  })

  it('never return the marker of a value that was left out', async () => {
    const engine = createQueryEngine({ schema, store: testStore(), assets: testAssets() })
    for (const query of QUERIES)
      expect(JSON.stringify(await engine.execute(query)), JSON.stringify(query)).not.toContain('$leftOut')
  })

  it('read nothing back when the selection is in the index', async () => {
    const store = counting(testStore())
    const engine = createQueryEngine({ schema, store })
    const response = await engine.execute({
      from: 'post',
      where: { status: 'done' },
      select: { title: true, tags: true, author: { name: true } },
      orderBy: [{ field: 'publishedAt' }],
    })
    expect(response.items.length).toBeGreaterThan(0)
    expect(store.read).toEqual([])
  })

  it('read back only the page of documents that is returned', async () => {
    const body = [{ _type: 'block', _key: 'b', children: [], markDefs: [] }]
    const posts = Array.from({ length: 50 }, (_unused, at) =>
      doc(`post-${String(at).padStart(2, '0')}`, 'post', { _locale: 'en', title: `Post ${at}`, body }),
    )
    const store = counting(testStore({ published: posts, drafts: [] }))
    const engine = createQueryEngine({ schema, store })
    const response = await engine.execute({ from: 'post', limit: 5, orderBy: [{ field: 'title' }] })
    expect(response.items).toHaveLength(5)
    expect((response.items[0] as StoredDocument).body).toEqual(body)
    expect(store.read.sort()).toEqual(response.items.map((item) => (item as StoredDocument)._id).sort())

    // A second run finds them in the cache.
    store.read.length = 0
    await engine.execute({ from: 'post', limit: 5, orderBy: [{ field: 'title' }] })
    expect(store.read).toEqual([])
  })

  it('bound the cache of documents read back', async () => {
    const body = [{ _type: 'block', _key: 'b', children: [], markDefs: [] }]
    const posts = Array.from({ length: 20 }, (_unused, at) =>
      doc(`post-${String(at).padStart(2, '0')}`, 'post', { _locale: 'en', title: `Post ${at}`, body }),
    )
    const store = counting(testStore({ published: posts, drafts: [] }))
    const engine = createQueryEngine({ schema, store, index: { cacheSize: 5 } })
    expect((await engine.execute({ from: 'post' })).items).toHaveLength(20)
    store.read.length = 0
    await engine.execute({ from: 'post' })
    expect(store.read).toHaveLength(15)
  })

  it('read the draft copy back in the draft perspective', async () => {
    const store = counting(
      testStore({
        published: [doc('a', 'page', { slug: 'a', blocks: [{ _type: 'quote', _key: 'q', text: 'Live' }] })],
        drafts: [doc('a', 'page', { slug: 'a', blocks: [{ _type: 'quote', _key: 'q', text: 'Working' }] })],
      }),
    )
    const engine = createQueryEngine({ schema, store })
    const live = await engine.execute({ from: 'page', select: { blocks: { '*': true } } })
    const draft = await engine.execute({
      from: 'page',
      select: { blocks: { '*': true } },
      perspective: 'draft',
    })
    expect(JSON.stringify(live.items)).toContain('Live')
    expect(JSON.stringify(draft.items)).toContain('Working')
  })

  it('see a changed document after the store reports it', async () => {
    const store = testStore({ capabilities: { watch: true } })
    const engine = createQueryEngine({ schema, store })
    const query: Query = { from: 'post', where: { _id: 'second' }, select: { title: true, body: true } }
    expect(await engine.execute(query)).toEqual({ items: [{ title: 'Second post' }] })
    const body = [{ _type: 'block', _key: 'b', style: 'normal', children: [], markDefs: [] }]
    store.put({ ...published.find((item) => item._id === 'second')!, _rev: 'r2', body })
    expect(await engine.execute(query)).toEqual({ items: [{ title: 'Second post', body }] })
    store.put({ ...published.find((item) => item._id === 'second')!, _rev: 'r3', body: [] })
    expect(await engine.execute(query)).toEqual({ items: [{ title: 'Second post', body: [] }] })
  })

  it('return a document that vanished from the store without the values left out', async () => {
    const store = testStore()
    const engine = createQueryEngine({ schema, store })
    const query: Query = { from: 'post', where: { _id: 'hello' }, select: { title: true, body: true } }
    await engine.execute({ from: 'post', select: { title: true } })
    // Removed behind the engine's back: this store neither watches nor has a version token.
    store.remove('hello')
    expect(await engine.execute(query)).toEqual({ items: [{ title: 'Hello, world' }] })
  })
})
