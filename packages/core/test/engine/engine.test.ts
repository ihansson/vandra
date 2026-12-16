import { describe, expect, it } from 'vitest'
import {
  createQueryApi,
  createQueryEngine,
  isVandraError,
  type Query,
  type QueryEngineOptions,
  type ReadRule,
  referencedBy,
  type StoredDocument,
  Unsupported,
} from '../../src/index.js'
import { type Schema, schema } from '../fixtures/schema.js'
import { doc, published, type TestStoreOptions, testAssets, testStore } from './fixtures.js'

function setup(storeOptions: TestStoreOptions = {}, engineOptions: Partial<QueryEngineOptions> = {}) {
  const store = testStore(storeOptions)
  const assets = testAssets()
  const engine = createQueryEngine({ schema, store, assets, ...engineOptions })
  const run = async (query: Query, read?: ReadRule) => engine.execute(query, read ? { read } : {})
  const items = async (query: Query, read?: ReadRule) => (await run(query, read)).items as any[]
  const ids = async (query: Query, read?: ReadRule) =>
    (await items({ ...query, select: { _id: true } }, read)).map((row) => row._id as string)
  return { store, assets, engine, run, items, ids, vandra: createQueryApi<Schema>(engine.executor()) }
}

describe('filtering', () => {
  const { ids } = setup()
  const posts = (where: Query['where']) => ids({ from: 'post', where })

  it('returns every document of the type, ordered by id, with no filter', async () => {
    expect(await posts(undefined)).toEqual(['hello', 'hello-de', 'second', 'third-fr'])
  })

  it('compares scalars', async () => {
    expect(await posts({ slug: 'hello' })).toEqual(['hello'])
    expect(await posts({ rating: { gte: 4 } })).toEqual(['hello', 'hello-de'])
    expect(await posts({ rating: { lt: 4 } })).toEqual(['second'])
    expect(await posts({ status: { in: ['idea', 'writing'] } })).toEqual(['second', 'third-fr'])
    expect(await posts({ status: { nin: ['done'] } })).toEqual(['second', 'third-fr'])
    expect(await posts({ title: { contains: 'post' } })).toEqual(['second'])
    expect(await posts({ title: { startsWith: 'H' } })).toEqual(['hello', 'hello-de'])
    expect(await posts({ featured: true })).toEqual(['hello'])
    expect(await posts({ featured: { ne: true } })).toEqual(['hello-de', 'second', 'third-fr'])
    expect(await posts({ rating: { exists: false } })).toEqual(['third-fr'])
    expect(await posts({ _locale: 'de' })).toEqual(['hello-de'])
    expect(await posts({ _id: { in: ['second', 'nope'] } })).toEqual(['second'])
  })

  it('compares datetimes whatever offset the caller used', async () => {
    expect(await posts({ publishedAt: { lte: '2026-01-12T10:00:00+01:00' } })).toEqual(['hello', 'hello-de'])
    expect(await posts({ publishedAt: { gt: '2026-01-12T10:00:00+01:00' } })).toEqual(['second'])
    expect(await posts({ _createdAt: { gt: '2026-01-02' } })).toEqual(['hello'])
  })

  it('tests lists, objects and opaque fields', async () => {
    expect(await posts({ tags: { contains: 'news' } })).toEqual(['hello', 'second'])
    expect(await posts({ tags: { exists: false } })).toEqual(['hello-de', 'third-fr'])
    expect(await posts({ coAuthors: { contains: 'ada' } })).toEqual(['third-fr'])
    expect(await posts({ seo: { title: 'Hello SEO' } })).toEqual(['hello'])
    expect(await posts({ seo: { title: { exists: false } } })).toEqual(['hello-de', 'second', 'third-fr'])
    expect(await posts({ body: { exists: true } })).toEqual(['hello'])
  })

  it('filters through references', async () => {
    expect(await posts({ author: 'grace' })).toEqual(['second', 'third-fr'])
    expect(await posts({ author: { name: { startsWith: 'Ada' } } })).toEqual(['hello', 'hello-de'])
    expect(await posts({ author: { employer: 'acme' } })).toEqual(['hello', 'hello-de'])
    expect(await posts({ owner: { _id: { exists: true } } })).toEqual(['hello', 'second'])
    expect(await posts({ owner: { _id: { exists: false } } })).toEqual(['hello-de', 'third-fr'])
    // A reference to several types: the filter applies to targets of the type it fits.
    expect(await posts({ owner: { legalName: 'Acme Ltd' } })).toEqual(['hello'])
    expect(await posts({ owner: { name: 'Grace Hopper' } })).toEqual(['second'])
    // A dangling reference matches nothing and breaks nothing.
    expect(await ids({ from: 'person', where: { favouritePost: { slug: 'hello' } } })).toEqual([])
    expect(await ids({ from: 'person', where: { favouritePost: 'gone' } })).toEqual(['ada'])
  })

  it('combines filters', async () => {
    expect(await posts({ $or: [{ rating: 5 }, { status: 'idea' }] })).toEqual(['hello', 'third-fr'])
    expect(await posts({ $and: [{ status: 'done' }, { $not: { _locale: 'de' } }] })).toEqual(['hello'])
    expect(await posts({ status: 'done', $not: { author: { name: 'Ada Lovelace' } } })).toEqual([])
    expect(await posts({ $or: [] })).toEqual([])
  })

  it('matches a localised field in any locale when the query names none', async () => {
    expect(await ids({ from: 'page', where: { title: 'Über uns' } })).toEqual(['about'])
    expect(await ids({ from: 'page', where: { title: 'About' } })).toEqual(['about'])
    expect(await ids({ from: 'page', where: { subtitle: { exists: false } } })).toEqual(['pricing'])
  })

  it('matches a localised field as the query locale returns it', async () => {
    const de = { code: 'de' }
    expect(await ids({ from: 'page', where: { title: 'Über uns' }, locale: de })).toEqual(['about'])
    expect(await ids({ from: 'page', where: { title: 'About' }, locale: de })).toEqual([])
    // "Pricing" has no German title, so German falls back to the default locale.
    expect(await ids({ from: 'page', where: { title: 'Pricing' }, locale: de })).toEqual(['pricing'])
    expect(
      await ids({ from: 'page', where: { title: 'Pricing' }, locale: { code: 'de', fallback: false } }),
    ).toEqual([])
  })
})

describe('ordering, paging and counting', () => {
  const { ids, run, vandra } = setup()

  it('orders by one field or several, with missing values last', async () => {
    expect(await ids({ from: 'post', orderBy: [{ field: 'rating' }] })).toEqual([
      'second',
      'hello-de',
      'hello',
      'third-fr',
    ])
    expect(await ids({ from: 'post', orderBy: [{ field: 'rating', direction: 'desc' }] })).toEqual([
      'hello',
      'hello-de',
      'second',
      'third-fr',
    ])
    expect(
      await ids({
        from: 'post',
        orderBy: [{ field: 'status' }, { field: 'publishedAt', direction: 'desc' }],
      }),
    ).toEqual(['hello-de', 'hello', 'third-fr', 'second'])
    expect(await ids({ from: 'post', orderBy: [{ field: '_createdAt', direction: 'desc' }] })).toEqual([
      'hello',
      'hello-de',
      'second',
      'third-fr',
    ])
  })

  it('orders a localised field by the value the locale returns', async () => {
    expect(await ids({ from: 'page', orderBy: [{ field: 'title', direction: 'desc' }] })).toEqual([
      'pricing',
      'about',
    ])
    expect(
      await ids({ from: 'page', orderBy: [{ field: 'title', direction: 'desc' }], locale: { code: 'de' } }),
    ).toEqual(['about', 'pricing'])
  })

  it('pages with limit and offset', async () => {
    expect(await ids({ from: 'post', limit: 2 })).toEqual(['hello', 'hello-de'])
    expect(await ids({ from: 'post', limit: 2, offset: 3 })).toEqual(['third-fr'])
    expect(await ids({ from: 'post', limit: 0 })).toEqual([])
  })

  it('pages with a cursor until the results run out', async () => {
    const query: Query = { from: 'post', orderBy: [{ field: 'rating', direction: 'desc' }], limit: 2 }
    const first = await run(query)
    expect(first.items.map((row: any) => row._id)).toEqual(['hello', 'hello-de'])
    expect(first.cursor).toEqual(expect.any(String))
    const second = await run({ ...query, cursor: first.cursor! })
    expect(second.items.map((row: any) => row._id)).toEqual(['second', 'third-fr'])
    expect(second.cursor).toBeUndefined()
  })

  it('refuses a cursor from a query with another order', async () => {
    const { cursor } = await run({ from: 'post', limit: 1 })
    await expect(
      run({ from: 'post', orderBy: [{ field: 'rating' }], cursor: cursor! }),
    ).rejects.toMatchObject({
      code: 'invalid_query',
      path: ['cursor'],
    })
  })

  it('counts every match, ignoring paging', async () => {
    expect(await run({ from: 'post', where: { status: 'done' }, limit: 1, count: true })).toMatchObject({
      count: 2,
    })
    expect((await run({ from: 'post' })).count).toBeUndefined()
    expect(
      await vandra
        .from('post')
        .where({ rating: { gte: 4 } })
        .count(),
    ).toBe(2)
  })

  it('serves the typed builder', async () => {
    const rows = await vandra
      .from('post')
      .where({ author: { name: 'Grace Hopper' } })
      .select({ title: true, author: { name: true } })
      .orderBy('publishedAt', 'desc')
    expect(rows).toEqual([
      { title: 'Second post', author: { name: 'Grace Hopper' } },
      { title: 'Troisième', author: { name: 'Grace Hopper' } },
    ])
    expect(await vandra.from('post').byId('second')).toMatchObject({ _id: 'second', title: 'Second post' })
    expect(await vandra.from('post').byId('ada')).toBeNull()
    expect(await vandra.from('person').where({ name: 'Nobody' }).first()).toBeNull()
  })

  it('finds text with a basic match when the store has no search', async () => {
    expect(await ids({ from: 'post', search: 'works' })).toEqual(['hello'])
    expect(await ids({ from: 'post', search: 'hallo WELT' })).toEqual(['hello-de'])
    expect(await ids({ from: 'page', search: 'über' })).toEqual(['about'])
    expect(await ids({ from: 'post', search: 'nothing-like-this' })).toEqual([])
  })
})

describe('whole documents', () => {
  const { items, assets } = setup()

  it('returns the schema fields, with assets resolved and references left as they are', async () => {
    const [ada] = await items({ from: 'person', where: { _id: 'ada' } })
    expect(ada).toEqual({
      _id: 'ada',
      _type: 'person',
      _rev: 'rev-ada',
      _createdAt: '2026-01-01T00:00:00.000Z',
      _updatedAt: '2026-01-02T00:00:00.000Z',
      _updatedBy: 'test',
      name: 'Ada Lovelace',
      photo: {
        _ref: 'img1',
        url: 'https://assets.test/abc123.jpg',
        mimeType: 'image/jpeg',
        width: 2400,
        height: 1600,
        credit: 'Jo',
        alt: 'The team',
        hotspot: { x: 0.4, y: 0.3 },
      },
      employer: { _ref: 'acme' },
      favouritePost: { _ref: 'gone' },
    })
  })

  it('leaves out fields the schema does not have, and keeps locale system fields', async () => {
    const [hello] = await items({ from: 'post', where: { _id: 'hello' } })
    expect(hello).not.toHaveProperty('legacy')
    expect(hello).toMatchObject({
      _locale: 'en',
      _translationKey: 'hello',
      coAuthors: [{ _ref: 'grace', _key: 'c1' }],
    })
    expect(hello.blocks[0]).toEqual({
      _key: 'h1',
      _type: 'hero',
      heading: 'Welcome',
      image: expect.objectContaining({
        _ref: 'img1',
        url: 'https://assets.test/abc123.jpg',
        alt: 'Hero alt',
      }),
    })
  })

  it('uses this use of an asset for alt and adds per-use fields', async () => {
    const [about] = await items({ from: 'page', where: { _id: 'about' }, select: { cover: true } })
    expect(about.cover).toMatchObject({
      alt: 'Cover alt',
      caption: 'At the offsite',
      crop: { top: 0, bottom: 0.2, left: 0, right: 0 },
      credit: 'Jo',
    })
  })

  it('returns assets as stored for a raw query, without asking for a URL', async () => {
    const before = assets.calls.length
    const [about] = await items({ from: 'page', where: { _id: 'about' }, select: { cover: true }, raw: true })
    expect(about.cover).toEqual({
      _ref: 'img1',
      alt: 'Cover alt',
      crop: { top: 0, bottom: 0.2, left: 0, right: 0 },
      caption: 'At the offsite',
    })
    expect(assets.calls.length).toBe(before)
  })

  it('leaves out an asset field whose asset is missing', async () => {
    const { items } = setup({ published: published.filter((item) => item._id !== 'img1') })
    const [ada] = await items({ from: 'person', where: { _id: 'ada' } })
    expect(ada).not.toHaveProperty('photo')
  })

  it('says so when an asset needs a URL and there is no asset store', async () => {
    const engine = createQueryEngine({ schema, store: testStore() })
    await expect(engine.execute({ from: 'person' })).rejects.toMatchObject({ code: 'unsupported' })
    await expect(engine.execute({ from: 'person', raw: true })).resolves.toBeDefined()
  })

  it('keeps rich text whole, shaping custom blocks and annotations', async () => {
    const [hello] = await items({ from: 'post', where: { _id: 'hello' }, select: { body: true } })
    expect(hello.body).toHaveLength(3)
    expect(hello.body[0].children).toHaveLength(3)
    expect(hello.body[0].markDefs).toEqual([
      { _key: 'm1', _type: 'internalLink', target: { _ref: 'about' } },
      { _key: 'm2', _type: 'link', href: 'https://example.com' },
    ])
    expect(hello.body[1]).toEqual({
      _key: 'b2',
      _type: 'callToAction',
      label: 'Start',
      page: { _ref: 'about' },
    })
    // A block type the schema no longer has is returned as stored.
    expect(hello.body[2]).toEqual({ _type: 'retired', _key: 'b3', note: 'no longer in the schema' })
  })
})

describe('selection', () => {
  const { items } = setup()
  const one = async (query: Query) => (await items(query))[0]

  it('returns exactly the selected fields, in the order written', async () => {
    const row = await one({
      from: 'post',
      where: { _id: 'hello' },
      select: { slug: true, _id: true, title: true },
    })
    expect(row).toEqual({ slug: 'hello', _id: 'hello', title: 'Hello, world' })
    expect(Object.keys(row)).toEqual(['slug', '_id', 'title'])
    expect(await one({ from: 'post', where: { _id: 'third-fr' }, select: { rating: true } })).toEqual({})
  })

  it('expands a wildcard and lets other keys override it', async () => {
    const row = await one({
      from: 'post',
      where: { _id: 'hello' },
      select: { '*': true, author: { name: true } },
    })
    expect(row).toMatchObject({ _id: 'hello', title: 'Hello, world', author: { name: 'Ada Lovelace' } })
    expect(row.owner).toEqual({ _ref: 'acme' })
  })

  it('selects inside objects', async () => {
    expect(await one({ from: 'post', where: { _id: 'hello' }, select: { seo: { title: true } } })).toEqual({
      seo: { title: 'Hello SEO' },
    })
  })

  it('follows references, to several levels', async () => {
    expect(
      await one({
        from: 'post',
        where: { _id: 'hello' },
        select: { author: { name: true, employer: { legalName: true, founder: { _id: true } } } },
      }),
    ).toEqual({
      author: { name: 'Ada Lovelace', employer: { legalName: 'Acme Ltd', founder: { _id: 'ada' } } },
    })
  })

  it('resolves a missing target to null and drops it from lists', async () => {
    expect(
      await one({ from: 'person', where: { _id: 'ada' }, select: { favouritePost: { title: true } } }),
    ).toEqual({
      favouritePost: null,
    })
    expect(
      await one({ from: 'person', where: { _id: 'grace' }, select: { favouritePost: { title: true } } }),
    ).toEqual({})
    const page = await one({
      from: 'page',
      where: { _id: 'about' },
      select: { blocks: { teamList: { members: { name: true } } } },
    })
    expect(page.blocks).toEqual([
      { _key: 'k2', _type: 'teamList', members: [{ name: 'Ada Lovelace' }, { name: 'Grace Hopper' }] },
    ])
  })

  it('selects unions by tag, with the wildcard covering the rest', async () => {
    const page = await one({
      from: 'page',
      where: { _id: 'about' },
      select: {
        blocks: { '*': true, hero: { heading: true }, teamList: { '*': true, members: { name: true } } },
      },
    })
    expect(page.blocks).toEqual([
      { _key: 'k1', _type: 'hero', heading: 'About us' },
      {
        _key: 'k2',
        _type: 'teamList',
        title: 'Team',
        members: [{ name: 'Ada Lovelace' }, { name: 'Grace Hopper' }],
      },
      { _key: 'k3', _type: 'quote', text: 'Nice.' },
    ])
    const heroes = await one({ from: 'page', where: { _id: 'about' }, select: { blocks: { hero: true } } })
    expect(heroes.blocks).toEqual([
      {
        _key: 'k1',
        _type: 'hero',
        heading: 'About us',
        image: expect.objectContaining({ url: expect.any(String) }),
      },
    ])
  })

  it('accepts `_key` and `_type` in a member selection, which are returned anyway', async () => {
    const page = await one({
      from: 'page',
      where: { _id: 'about' },
      select: { blocks: { hero: { _key: true, _type: true, heading: true } } },
    })
    expect(page.blocks).toEqual([{ _key: 'k1', _type: 'hero', heading: 'About us' }])
    await expect(
      one({ from: 'page', where: { _id: 'about' }, select: { blocks: { hero: { _key: { x: true } } } } }),
    ).rejects.toMatchObject({ code: 'invalid_query' })
  })

  it('selects a reference to several types by type name', async () => {
    const select: Query['select'] = { owner: { person: { name: true }, organisation: { legalName: true } } }
    expect(await items({ from: 'post', where: { owner: { _id: { exists: true } } }, select })).toEqual([
      { owner: { _type: 'organisation', legalName: 'Acme Ltd' } },
      { owner: { _type: 'person', name: 'Grace Hopper' } },
    ])
    // A type that is neither listed nor covered by a wildcard resolves to null.
    expect(
      await items({
        from: 'post',
        where: { owner: { _id: { exists: true } } },
        select: { owner: { person: true } },
      }),
    ).toEqual([{ owner: null }, { owner: expect.objectContaining({ _id: 'grace', _type: 'person' }) }])
  })

  it('resolves references inside rich text', async () => {
    const row = await one({
      from: 'post',
      where: { _id: 'hello' },
      select: {
        body: {
          callToAction: { '*': true, page: { slug: true } },
          internalLink: { target: { post: { slug: true }, page: { slug: true, _type: true } } },
        },
      },
    })
    expect(row.body).toHaveLength(2)
    // The text block is whole. Annotations that were not selected are left out.
    expect(row.body[0].children).toHaveLength(3)
    expect(row.body[0].markDefs).toEqual([
      { _key: 'm1', _type: 'internalLink', target: { _type: 'page', slug: 'about' } },
    ])
    expect(row.body[1]).toEqual({
      _key: 'b2',
      _type: 'callToAction',
      label: 'Start',
      page: { slug: 'about' },
    })
  })

  it('queries several types at once', async () => {
    const whole = await items({ from: ['person', 'organisation'] })
    expect(whole.map((row) => `${row._type}:${row._id}`)).toEqual([
      'organisation:acme',
      'person:ada',
      'person:grace',
    ])
    const rows = await items({
      from: ['person', 'organisation'],
      select: { person: { name: true }, organisation: { legalName: true } },
      orderBy: [{ field: '_id', direction: 'desc' }],
    })
    expect(rows).toEqual([
      { _type: 'person', name: 'Grace Hopper' },
      { _type: 'person', name: 'Ada Lovelace' },
      { _type: 'organisation', legalName: 'Acme Ltd' },
    ])
    // Types the selection does not cover are left out, and not counted.
    const { run } = setup()
    expect(
      await run({ from: ['person', 'organisation'], select: { person: { name: true } }, count: true }),
    ).toEqual({
      items: [
        { _type: 'person', name: 'Ada Lovelace' },
        { _type: 'person', name: 'Grace Hopper' },
      ],
      count: 2,
    })
  })
})

describe('reverse references', () => {
  const { items, vandra } = setup()

  it('lists and counts the documents that point here', async () => {
    const rows = await vandra
      .from('person')
      .select({
        name: true,
        posts: referencedBy('post', 'author', { select: { slug: true }, orderBy: ['publishedAt', 'desc'] }),
        postCount: referencedBy('post', 'author', { count: true }),
        coAuthored: referencedBy('post', 'coAuthors', { select: { _id: true } }),
      })
      .orderBy('name')
    expect(rows).toEqual([
      {
        name: 'Ada Lovelace',
        posts: [{ slug: 'hallo' }, { slug: 'hello' }],
        postCount: 2,
        coAuthored: [{ _id: 'third-fr' }],
      },
      {
        name: 'Grace Hopper',
        posts: [{ slug: 'second' }, { slug: 'troisieme' }],
        postCount: 2,
        coAuthored: [{ _id: 'hello' }],
      },
    ])
  })

  it('applies its own filter and limit, and the locale of the query', async () => {
    const by = (form: Record<string, unknown>, locale?: Query['locale']) =>
      items({
        from: 'person',
        where: { _id: 'ada' },
        select: {
          posts: { $referencedBy: { type: 'post', field: 'author', select: { _id: true }, ...form } },
        },
        ...(locale ? { locale } : {}),
      }).then((rows) => rows[0].posts)
    expect(await by({ limit: 1 })).toEqual([{ _id: 'hello' }])
    expect(await by({ where: { rating: { lt: 5 } } })).toEqual([{ _id: 'hello-de' }])
    expect(await by({}, { code: 'de' })).toEqual([{ _id: 'hello-de' }])
    expect(await by({ count: true }, { code: 'fr' })).toBe(0)
    // With no selection the referring documents come back whole.
    const [ada] = await items({
      from: 'organisation',
      select: { people: { $referencedBy: { type: 'person', field: 'employer' } } },
    })
    expect(ada.people).toEqual([
      expect.objectContaining({ _id: 'ada', _type: 'person', name: 'Ada Lovelace' }),
    ])
  })

  it('defaults to 20', async () => {
    const many = Array.from({ length: 25 }, (_unused, at) =>
      doc(`p${String(at).padStart(2, '0')}`, 'post', {
        _locale: 'en',
        title: `Post ${at}`,
        author: { _ref: 'grace' },
      }),
    )
    const { items } = setup({ published: [...published, ...many] })
    const [grace] = await items({
      from: 'person',
      where: { _id: 'grace' },
      select: {
        posts: { $referencedBy: { type: 'post', field: 'author', select: { _id: true } } },
        total: { $referencedBy: { type: 'post', field: 'author', count: true } },
      },
    })
    expect(grace.posts).toHaveLength(20)
    expect(grace.total).toBe(27)
  })
})

describe('locale', () => {
  const { items, ids } = setup()
  const de = { code: 'de' }

  it('returns the whole map of a localised field without a locale', async () => {
    expect(await items({ from: 'page', select: { title: true, subtitle: true } })).toEqual([
      { title: { en: 'About', de: 'Über uns' }, subtitle: { fr: 'En bref' } },
      { title: { en: 'Pricing' } },
    ])
  })

  it('collapses a localised field, falling back to the default locale', async () => {
    expect(await items({ from: 'page', select: { title: true, subtitle: true }, locale: de })).toEqual([
      { title: 'Über uns' },
      { title: 'Pricing' },
    ])
  })

  it('tries the fallback locales first, in order', async () => {
    expect(
      await items({ from: 'page', select: { subtitle: true }, locale: { code: 'de', fallback: ['fr'] } }),
    ).toEqual([{ subtitle: 'En bref' }, {}])
  })

  it('returns the requested locale or nothing with fallback off', async () => {
    expect(
      await items({ from: 'page', select: { title: true }, locale: { code: 'de', fallback: false } }),
    ).toEqual([{ title: 'Über uns' }, {}])
  })

  it('lists every version of a document-localised type without a locale', async () => {
    expect(await ids({ from: 'post' })).toEqual(['hello', 'hello-de', 'second', 'third-fr'])
  })

  it('lists only the requested locale by default', async () => {
    expect(await ids({ from: 'post', locale: de })).toEqual(['hello-de'])
    expect(await ids({ from: 'post', locale: { code: 'en' } })).toEqual(['hello', 'second'])
  })

  it('adds fallback versions when asked, and says which locale each row is', async () => {
    expect(
      await items({
        from: 'post',
        select: { _id: true, _locale: true },
        locale: { ...de, includeFallback: true },
      }),
    ).toEqual([
      { _id: 'hello-de', _locale: 'de' },
      { _id: 'second', _locale: 'en' },
    ])
    expect(
      await ids({ from: 'post', locale: { code: 'de', fallback: ['fr'], includeFallback: true } }),
    ).toEqual(['hello-de', 'second', 'third-fr'])
    expect(
      await ids({ from: 'post', locale: { code: 'de', fallback: false, includeFallback: true } }),
    ).toEqual(['hello-de'])
  })

  it('filters after choosing versions, so a fallback row cannot stand in for a filtered one', async () => {
    expect(
      await ids({ from: 'post', where: { rating: 5 }, locale: { ...de, includeFallback: true } }),
    ).toEqual([])
  })

  it('leaves types that are not localised alone', async () => {
    expect(await ids({ from: 'person', locale: de })).toEqual(['ada', 'grace'])
  })

  it('resolves a reference to the requested version, then the chain, then the stored target', async () => {
    const featured = (locale?: Query['locale']) =>
      items({
        from: 'page',
        select: { featuredPost: { _id: true } },
        ...(locale ? { locale } : {}),
      }).then((rows) => rows.map((row) => row.featuredPost))
    expect(await featured()).toEqual([{ _id: 'hello' }, { _id: 'third-fr' }])
    expect(await featured(de)).toEqual([{ _id: 'hello-de' }, { _id: 'third-fr' }])
    expect(await featured({ code: 'fr' })).toEqual([{ _id: 'hello' }, { _id: 'third-fr' }])
    expect(await featured({ code: 'fr', fallback: ['de'] })).toEqual([
      { _id: 'hello-de' },
      { _id: 'third-fr' },
    ])
    // With fallback off a required reference can be null, as the types say.
    expect(await featured({ code: 'de', fallback: false })).toEqual([{ _id: 'hello-de' }, null])
  })

  it('collapses localised fields on documents reached through references', async () => {
    expect(
      await items({
        from: 'page',
        where: { _id: 'pricing' },
        select: { parent: { title: true } },
        locale: de,
      }),
    ).toEqual([{ parent: { title: 'Über uns' } }])
  })
})

describe('perspectives', () => {
  it('reads published copies only by default', async () => {
    const { items, ids } = setup()
    expect(await ids({ from: 'page' })).toEqual(['about', 'pricing'])
    const [about] = await items({ from: 'page', where: { _id: 'about' }, select: { title: true } })
    expect(about).toEqual({ title: { en: 'About', de: 'Über uns' } })
    expect(about).not.toHaveProperty('_status')
  })

  it('shows the draft where one exists, and marks every row', async () => {
    const { items } = setup()
    expect(
      await items({
        from: 'page',
        perspective: 'draft',
        select: { _id: true, title: true },
        locale: { code: 'en' },
      }),
    ).toEqual([
      { _id: 'about', title: 'About (draft)', _status: 'draft' },
      { _id: 'pricing', title: 'Pricing', _status: 'published' },
      { _id: 'wip', _status: 'draft' },
    ])
  })

  it('filters on _status in the draft perspective, and counts without reading', async () => {
    const { ids, run } = setup()
    const page = { from: 'page', perspective: 'draft' } as const
    expect(await ids({ ...page, where: { _status: 'draft' } })).toEqual(['about', 'wip'])
    expect(await ids({ ...page, where: { _status: 'published' } })).toEqual(['pricing'])
    expect(await ids({ ...page, where: { _status: 'draft', _id: 'about' } })).toEqual(['about'])
    expect(await run({ ...page, where: { _status: 'draft' }, limit: 0, count: true })).toEqual({
      items: [],
      count: 2,
    })
    await expect(run({ from: 'page', where: { _status: 'draft' } })).rejects.toMatchObject({
      code: 'invalid_query',
    })
    await expect(run({ ...page, where: { _status: 'old' } })).rejects.toMatchObject({ code: 'invalid_query' })
  })

  it('marks rows that do not pass complete validation when told how to check', async () => {
    const isComplete = (item: StoredDocument) => item.title !== undefined
    const { items } = setup({}, { isComplete })
    const rows = await items({ from: 'page', perspective: 'draft', select: { _id: true } })
    expect(rows).toEqual([
      { _id: 'about', _status: 'draft' },
      { _id: 'pricing', _status: 'published' },
      { _id: 'wip', _status: 'draft', _incomplete: true },
    ])
    expect((await items({ from: 'page', select: { _id: true } }))[0]).toEqual({ _id: 'about' })
  })

  it('reaches drafts through references in the draft perspective only', async () => {
    const { items } = setup()
    const parent = (perspective: 'draft' | 'published') =>
      items({
        from: 'page',
        where: { _id: 'pricing' },
        select: { parent: { title: true } },
        perspective,
      }).then((rows) => rows[0].parent.title.en)
    expect(await parent('published')).toBe('About')
    expect(await parent('draft')).toBe('About (draft)')
  })

  it('reads published copies for a draft query on a store without drafts', async () => {
    const { items } = setup({ drafts: [], capabilities: { drafts: false } })
    expect(await items({ from: 'page', perspective: 'draft', select: { _id: true } })).toEqual([
      { _id: 'about', _status: 'published' },
      { _id: 'pricing', _status: 'published' },
    ])
  })
})

describe('read rules', () => {
  const { ids, items, run } = setup()

  it('hides a type, also behind a reference', async () => {
    const read: ReadRule = (type) => type !== 'person'
    expect(await ids({ from: 'person' }, read)).toEqual([])
    expect((await items({ from: ['person', 'organisation'] }, read)).map((row) => row._id)).toEqual(['acme'])
    expect(
      await items({ from: 'post', where: { _id: 'hello' }, select: { author: { name: true } } }, read),
    ).toEqual([{ author: null }])
    expect(await ids({ from: 'post', where: { author: { name: 'Ada Lovelace' } } }, read)).toEqual([])
  })

  it('merges a filter into lists, counts, references and reverse lookups', async () => {
    const read: ReadRule = (type) => (type === 'post' ? { author: 'grace' } : true)
    expect(await run({ from: 'post', limit: 1, count: true, select: { _id: true } }, read)).toEqual({
      items: [{ _id: 'second' }],
      count: 2,
      cursor: expect.any(String),
    })
    expect(await items({ from: 'page', select: { featuredPost: { _id: true } } }, read)).toEqual([
      { featuredPost: null },
      { featuredPost: { _id: 'third-fr' } },
    ])
    expect(
      await items(
        { from: 'person', select: { n: { $referencedBy: { type: 'post', field: 'author', count: true } } } },
        read,
      ),
    ).toEqual([{ n: 0 }, { n: 2 }])
  })

  it('accepts a rule that filters through a reference', async () => {
    const read: ReadRule = (type) => (type === 'post' ? { author: { name: 'Ada Lovelace' } } : true)
    expect(await ids({ from: 'post' }, read)).toEqual(['hello', 'hello-de'])
  })

  it('is told the perspective', async () => {
    const read: ReadRule = (_type, { perspective }) => perspective === 'published'
    expect(await ids({ from: 'page' }, read)).toEqual(['about', 'pricing'])
    expect(await ids({ from: 'page', perspective: 'draft' }, read)).toEqual([])
  })

  it('hides an asset the caller may not read', async () => {
    const [ada] = await items({ from: 'person', where: { _id: 'ada' } }, (type) => type !== 'vandra.asset')
    expect(ada).not.toHaveProperty('photo')
  })

  it('reports a rule that does not fit the type as a server fault, not a bad query', async () => {
    const failure = await run({ from: 'post' }, () => ({ nope: 1 })).catch((error) => error)
    expect(isVandraError(failure) && failure.code).toBe('internal')
  })
})

describe('keeping the index current', () => {
  const newPerson = doc('linus', 'person', { name: 'Linus' })

  it('lists the store once and reuses the index', async () => {
    const { store, ids } = setup()
    await ids({ from: 'person' })
    await ids({ from: 'post' })
    expect(store.lists).toBe(1)
    await ids({ from: 'page', perspective: 'draft' })
    expect(store.lists).toBe(3)
  })

  it('follows the store through watch', async () => {
    const { store, ids, items } = setup({ capabilities: { watch: true } })
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
    store.put(newPerson)
    store.put(doc('grace', 'person', { name: 'Rear Admiral Hopper' }))
    store.remove('ada')
    expect(await items({ from: 'person', select: { name: true } })).toEqual([
      { name: 'Rear Admiral Hopper' },
      { name: 'Linus' },
    ])
    // Reference edges follow too.
    store.put(doc('second', 'post', { _locale: 'en', title: 'Second', author: { _ref: 'linus' } }))
    expect(
      await items({
        from: 'person',
        select: { _id: true, n: { $referencedBy: { type: 'post', field: 'author', count: true } } },
      }),
    ).toEqual([
      { _id: 'grace', n: 1 },
      { _id: 'linus', n: 1 },
    ])
    expect(store.lists).toBe(1)
  })

  it('follows the store through its version token', async () => {
    const { store, ids } = setup({ capabilities: { version: true } })
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
    store.put(newPerson)
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace', 'linus'])
    await ids({ from: 'person' })
    expect(store.lists).toBe(2)
  })

  it('is told about changes when the store can do neither', async () => {
    const { store, engine, ids } = setup()
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
    store.put(newPerson)
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
    engine.invalidate(['linus'])
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace', 'linus'])
    expect(store.lists).toBe(1)
    store.remove('linus')
    engine.invalidate()
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
    expect(store.lists).toBe(2)
  })

  it('stops watching when closed', async () => {
    const { store, engine, ids } = setup({ capabilities: { watch: true } })
    await ids({ from: 'person' })
    engine.close()
    store.put(newPerson)
    expect(await ids({ from: 'person' })).toEqual(['ada', 'grace'])
  })
})

describe('a store that runs queries itself', () => {
  const byId = (id: string) => published.find((item) => item._id === id)!

  it('is handed the checked query and its documents are shaped by the engine', async () => {
    const { store, run } = setup({
      query: () => ({ documents: [byId('second'), byId('hello')], count: 7, cursor: 'next' }),
    })
    const response = await run({
      from: 'post',
      where: { publishedAt: { gte: '2026-01-01' } },
      select: { title: true, author: { name: true } },
      orderBy: [{ field: 'publishedAt', direction: 'desc' }],
      limit: 2,
      count: true,
    })
    expect(response).toEqual({
      items: [
        { title: 'Second post', author: { name: 'Grace Hopper' } },
        { title: 'Hello, world', author: { name: 'Ada Lovelace' } },
      ],
      count: 7,
      cursor: 'next',
    })
    expect(store.pushed[0]).toMatchObject({
      from: 'post',
      where: { publishedAt: { gte: '2026-01-01T00:00:00.000Z' } },
      perspective: 'published',
      limit: 2,
    })
    expect(store.lists).toBe(0)
  })

  it('receives read rules merged into the query', async () => {
    const { store, run } = setup({ query: () => ({ documents: [] }) })
    const read: ReadRule = (type) => (type === 'post' ? { author: 'grace' } : type !== 'person')
    await run({ from: 'post', where: { status: 'done' } }, read)
    expect(store.pushed[0]!.where).toEqual({ $and: [{ status: 'done' }, { author: 'grace' }] })
    await run({ from: ['post', 'page', 'person'] }, read)
    expect(store.pushed[1]).toMatchObject({
      from: ['post', 'page'],
      where: { $or: [{ $and: [{ _type: 'post' }, { author: 'grace' }] }, { _type: 'page' }] },
    })
    await run({ from: 'person' }, read)
    expect(store.pushed).toHaveLength(2)
  })

  it('is handed _status at the top level of the filter, beside any read rule', async () => {
    const { store, run } = setup({ query: () => ({ documents: [], count: 3 }) })
    const page = { from: 'page', perspective: 'draft' } as const
    expect(await run({ ...page, where: { _status: 'draft' }, limit: 0, count: true })).toEqual({
      items: [],
      count: 3,
    })
    expect(store.pushed[0]!.where).toEqual({ _status: 'draft' })
    await run({ ...page, where: { _status: 'published', slug: 'about' } })
    expect(store.pushed[1]!.where).toEqual({ slug: 'about', _status: 'published' })
    const read: ReadRule = () => ({ slug: 'pricing' })
    await run({ ...page, where: { _status: 'draft', slug: 'about' } }, read)
    expect(store.pushed[2]!.where).toEqual({
      $and: [{ slug: 'about' }, { slug: 'pricing' }],
      _status: 'draft',
    })
    await run({ ...page, where: { _status: 'draft' } }, read)
    expect(store.pushed[3]!.where).toEqual({ slug: 'pricing', _status: 'draft' })
    expect(store.lists).toBe(0)
  })

  it('is asked for referrers and translations too', async () => {
    const { store, items } = setup({
      query: (q) => {
        if (q.from === 'person') return { documents: [byId('ada')] }
        if (q.from === 'page') return { documents: [byId('about')] }
        if (q.where?._translationKey === 'hello') return { documents: [byId('hello'), byId('hello-de')] }
        return { documents: [byId('hello'), byId('hello-de')] }
      },
    })
    expect(
      await items({
        from: 'person',
        select: { posts: { $referencedBy: { type: 'post', field: 'author', select: { _id: true } } } },
      }),
    ).toEqual([{ posts: [{ _id: 'hello' }, { _id: 'hello-de' }] }])
    expect(store.pushed[1]).toEqual({ from: 'post', where: { author: 'ada' }, perspective: 'published' })
    expect(
      await items({ from: 'page', select: { featuredPost: { _id: true } }, locale: { code: 'de' } }),
    ).toEqual([{ featuredPost: { _id: 'hello-de' } }])
    expect(store.lists).toBe(0)
  })

  it('falls back to the index for a query the store cannot translate', async () => {
    const { store, ids } = setup({ query: () => Unsupported })
    expect(await ids({ from: 'post', where: { author: { name: 'Grace Hopper' } } })).toEqual([
      'second',
      'third-fr',
    ])
    expect(store.pushed).toHaveLength(1)
    expect(store.lists).toBe(1)
  })
})
