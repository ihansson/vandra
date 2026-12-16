import { describe, expect, it } from 'vitest'
import {
  type AggregateRow,
  checkQuery,
  createQueryApi,
  createQueryEngine,
  isVandraError,
  type Query,
  type ReadRule,
  Unsupported,
} from '../../src/index.js'
import { type Schema, schema } from '../fixtures/schema.js'
import { doc, type TestStoreOptions, testStore } from './fixtures.js'

function setup(storeOptions: TestStoreOptions = {}) {
  const store = testStore(storeOptions)
  const engine = createQueryEngine({ schema, store })
  const run = async (query: Query, read?: ReadRule) =>
    (await engine.execute(query, read ? { read } : {})) as { items: AggregateRow[]; cursor?: string }
  const rows = async (query: Query, read?: ReadRule) => (await run(query, read)).items
  return { store, engine, run, rows, vandra: createQueryApi<Schema>(engine.executor()) }
}

function rejected(query: unknown): { message: string; path: unknown } {
  try {
    checkQuery(schema, query)
  } catch (error) {
    if (!isVandraError(error)) throw error
    expect(error.code).toBe('invalid_query')
    return { message: error.message, path: error.path }
  }
  throw new Error(`Expected the query to be rejected: ${JSON.stringify(query)}`)
}

describe('aggregate queries', () => {
  const { rows, run, vandra } = setup()

  it('counts and measures the whole set when nothing is grouped', async () => {
    expect(
      await rows({
        from: 'post',
        aggregate: { sum: ['rating'], avg: ['rating'], min: ['rating'], max: ['rating'] },
      }),
    ).toEqual([
      {
        group: {},
        count: 4,
        sum: { rating: 12 },
        avg: { rating: 4 },
        min: { rating: 3 },
        max: { rating: 5 },
      },
    ])
  })

  it('still answers with one row over no documents', async () => {
    expect(
      await rows({ from: 'post', where: { slug: 'nope' }, aggregate: { sum: ['rating'], avg: ['rating'] } }),
    ).toEqual([{ group: {}, count: 0, sum: { rating: 0 }, avg: { rating: null } }])
    expect(await rows({ from: 'post', where: { slug: 'nope' }, aggregate: { groupBy: ['status'] } })).toEqual(
      [],
    )
  })

  it('groups by a datetime by month, in UTC, with documents that have none under null, last', async () => {
    expect(
      await rows({ from: 'post', aggregate: { groupBy: [{ field: 'publishedAt', by: 'month' }] } }),
    ).toEqual([
      { group: { publishedAt: '2026-01' }, count: 2 },
      { group: { publishedAt: '2026-02' }, count: 1 },
      { group: { publishedAt: null }, count: 1 },
    ])
    expect(
      await rows({ from: 'post', aggregate: { groupBy: [{ field: 'publishedAt', by: 'year' }] } }),
    ).toEqual([
      { group: { publishedAt: '2026' }, count: 3 },
      { group: { publishedAt: null }, count: 1 },
    ])
    expect(
      await rows({ from: 'post', aggregate: { groupBy: [{ field: '_createdAt', by: 'day' }] } }),
    ).toEqual([
      { group: { _createdAt: '2026-01-01' }, count: 3 },
      { group: { _createdAt: '2026-01-05' }, count: 1 },
    ])
  })

  it('groups by several fields, by a reference, and orders the groups', async () => {
    expect(
      await rows({
        from: 'post',
        aggregate: { groupBy: ['author', 'status'], sum: ['rating'] },
        orderBy: [{ field: 'count', direction: 'desc' }],
      }),
    ).toEqual([
      { group: { author: 'ada', status: 'done' }, count: 2, sum: { rating: 9 } },
      { group: { author: 'grace', status: 'idea' }, count: 1, sum: { rating: 0 } },
      { group: { author: 'grace', status: 'writing' }, count: 1, sum: { rating: 3 } },
    ])
    expect(
      await rows({
        from: 'post',
        aggregate: { groupBy: ['author'], max: ['rating'] },
        orderBy: [{ field: 'max.rating' }],
      }),
    ).toEqual([
      { group: { author: 'grace' }, count: 2, max: { rating: 3 } },
      { group: { author: 'ada' }, count: 2, max: { rating: 5 } },
    ])
    expect(
      await rows({
        from: 'post',
        aggregate: { groupBy: ['featured'] },
        orderBy: [{ field: 'group.featured' }],
      }),
    ).toEqual([
      { group: { featured: true }, count: 1 },
      { group: { featured: null }, count: 3 },
    ])
  })

  it('applies the filter, the locale and the read rules before counting', async () => {
    expect(await rows({ from: 'post', where: { rating: { gte: 4 } }, aggregate: {} })).toEqual([
      { group: {}, count: 2 },
    ])
    expect(await rows({ from: 'post', locale: { code: 'de' }, aggregate: { groupBy: ['status'] } })).toEqual([
      { group: { status: 'done' }, count: 1 },
    ])
    const doneOnly: ReadRule = (type) => (type === 'post' ? { status: 'done' } : true)
    expect(await rows({ from: 'post', aggregate: {} }, doneOnly)).toEqual([{ group: {}, count: 2 }])
    const hidden: ReadRule = (type) => type !== 'post'
    expect(await rows({ from: 'post', aggregate: {} }, hidden)).toEqual([{ group: {}, count: 0 }])
    expect(await rows({ from: 'post', aggregate: { groupBy: ['status'] } }, hidden)).toEqual([])
  })

  it('counts drafts in the draft perspective', async () => {
    expect(await rows({ from: 'page', aggregate: {} })).toEqual([{ group: {}, count: 2 }])
    expect(await rows({ from: 'page', perspective: 'draft', aggregate: {} })).toEqual([
      { group: {}, count: 3 },
    ])
    expect(
      await rows({ from: 'page', perspective: 'draft', where: { _status: 'draft' }, aggregate: {} }),
    ).toEqual([{ group: {}, count: 2 }])
  })

  it('pages through groups with a cursor', async () => {
    const query: Query = { from: 'post', aggregate: { groupBy: ['slug'] }, limit: 3 }
    const first = await run(query)
    expect(first.items.map((row) => row.group.slug)).toEqual(['hallo', 'hello', 'second'])
    expect(first.cursor).toBeTypeOf('string')
    const second = await run({ ...query, cursor: first.cursor! })
    expect(second.items.map((row) => row.group.slug)).toEqual(['troisieme'])
    expect(second.cursor).toBeUndefined()
    expect(await rows({ ...query, offset: 3 })).toEqual(second.items)
    // A cursor is tied to its groups and its order.
    await expect(run({ ...query, orderBy: [{ field: 'count' }], cursor: first.cursor! })).rejects.toThrow(
      /other groups or another order/,
    )
  })

  it('reads a value only when it has the field’s type', async () => {
    const odd = setup({
      published: [
        doc('a', 'post', { slug: 'a', rating: '5', publishedAt: '2026', status: 3 }),
        doc('b', 'post', { slug: 'b', rating: 2, publishedAt: '2026-04-01T00:00:00.000Z' }),
      ],
      drafts: [],
    })
    expect(
      await odd.rows({
        from: 'post',
        aggregate: { groupBy: [{ field: 'publishedAt', by: 'month' }, 'status'], sum: ['rating'] },
      }),
    ).toEqual([
      { group: { publishedAt: '2026-04', status: null }, count: 1, sum: { rating: 2 } },
      { group: { publishedAt: null, status: null }, count: 1, sum: { rating: 0 } },
    ])
  })

  it('has a typed builder whose rows and order keys come from the spec', async () => {
    const perMonth = await vandra
      .from('post')
      .where({ status: 'done' })
      .aggregate({ groupBy: [{ field: 'publishedAt', by: 'month' }, 'status'], avg: ['rating'] })
      .orderBy('group.publishedAt', 'desc')
    expect(perMonth).toEqual([
      { group: { publishedAt: '2026-01', status: 'done' }, count: 2, avg: { rating: 4.5 } },
    ])
    const page = await vandra
      .from('post')
      .aggregate({ groupBy: ['author'] })
      .orderBy('count')
      .limit(1)
      .page()
    expect(page.items).toHaveLength(1)
    expect(page.cursor).toBeTypeOf('string')
    expect(vandra.from('post').select({ title: true }).limit(3).aggregate({}).toJSON()).toEqual({
      from: 'post',
      aggregate: {},
    })
  })
})

describe('pushing an aggregate down to a store', () => {
  it('hands the whole aggregate to a store that declares it, with the read rule inside', async () => {
    const groups: AggregateRow[] = [{ group: { status: 'done' }, count: 7 }]
    const { store, run } = setup({
      capabilities: { aggregate: true },
      query: () => ({ documents: [], groups, cursor: 'next' }),
    })
    const read: ReadRule = (type) => (type === 'post' ? { featured: true } : true)
    expect(await run({ from: 'post', aggregate: { groupBy: ['status'] } }, read)).toEqual({
      items: groups,
      cursor: 'next',
    })
    expect(store.pushed).toEqual([
      {
        from: 'post',
        where: { featured: true },
        aggregate: { groupBy: [{ field: 'status' }] },
        limit: 1000,
        perspective: 'published',
      },
    ])
  })

  it('asks a store that cannot group for the documents, and groups them in core', async () => {
    const { store, rows } = setup({
      query: (q) => {
        if (q.aggregate) throw new Error('A store without the capability was given an aggregate')
        return { documents: [doc('x', 'post', { rating: 2 }), doc('y', 'post', { rating: 5 })] }
      },
    })
    expect(
      await rows({ from: 'post', aggregate: { max: ['rating'] }, orderBy: [{ field: 'count' }], limit: 5 }),
    ).toEqual([{ group: {}, count: 2, max: { rating: 5 } }])
    expect(store.pushed).toEqual([{ from: 'post', perspective: 'published' }])
  })

  it('answers itself when the store says Unsupported', async () => {
    const { rows } = setup({ capabilities: { aggregate: true }, query: () => Unsupported })
    expect(await rows({ from: 'post', aggregate: {} })).toEqual([{ group: {}, count: 4 }])
  })
})

describe('checking an aggregate query', () => {
  it('normalises the groups and fills in the limit', () => {
    expect(
      checkQuery(schema, {
        from: 'post',
        aggregate: { groupBy: ['status', { field: 'publishedAt', by: 'day' }], sum: ['rating'] },
        orderBy: [{ field: 'sum.rating' }],
      }),
    ).toEqual({
      from: 'post',
      aggregate: { groupBy: [{ field: 'status' }, { field: 'publishedAt', by: 'day' }], sum: ['rating'] },
      orderBy: [{ field: 'sum.rating', direction: 'asc' }],
      limit: 1000,
      perspective: 'published',
    })
  })

  it('rejects what an aggregate cannot do', () => {
    expect(rejected({ from: ['post', 'page'], aggregate: {} }).path).toEqual(['from'])
    for (const key of ['select', 'search', 'count', 'raw', 'richText', 'stega'] as const)
      expect(
        rejected({
          from: 'post',
          aggregate: {},
          [key]:
            key === 'select'
              ? { title: true }
              : key === 'search'
                ? 'x'
                : key === 'richText'
                  ? 'markdown'
                  : true,
        }).path,
      ).toEqual([key])
    expect(rejected({ from: 'post', aggregate: [] }).path).toEqual(['aggregate'])
    expect(rejected({ from: 'post', aggregate: { having: {} } }).path).toEqual(['aggregate', 'having'])
    expect(rejected({ from: 'post', aggregate: { groupBy: [] } }).path).toEqual(['aggregate', 'groupBy'])
    expect(rejected({ from: 'post', aggregate: { groupBy: ['nope'] } }).message).toContain(
      '"nope" is not a field',
    )
    expect(rejected({ from: 'post', aggregate: { groupBy: ['tags'] } }).message).toContain('array field')
    expect(rejected({ from: 'post', aggregate: { groupBy: ['seo'] } }).message).toContain('object field')
    expect(rejected({ from: 'post', aggregate: { groupBy: ['coAuthors'] } }).message).toContain('array field')
    expect(rejected({ from: 'page', aggregate: { groupBy: ['title'] } }).message).toContain('localised')
    expect(rejected({ from: 'post', aggregate: { groupBy: ['status', 'status'] } }).message).toContain(
      'twice',
    )
    expect(
      rejected({ from: 'post', aggregate: { groupBy: [{ field: 'status', by: 'month' }] } }).path,
    ).toEqual(['aggregate', 'groupBy', '0', 'by'])
    expect(
      rejected({ from: 'post', aggregate: { groupBy: [{ field: 'publishedAt', by: 'week' }] } }).message,
    ).toContain('year, month, day')
    expect(rejected({ from: 'post', aggregate: { sum: ['title'] } }).message).toContain('takes number fields')
    expect(rejected({ from: 'post', aggregate: { avg: [] } }).path).toEqual(['aggregate', 'avg'])
    expect(rejected({ from: 'post', aggregate: {}, orderBy: [{ field: 'rating' }] }).path).toEqual([
      'orderBy',
      '0',
      'field',
    ])
    expect(
      rejected({ from: 'post', aggregate: { groupBy: ['status'] }, orderBy: [{ field: 'sum.rating' }] }).path,
    ).toEqual(['orderBy', '0', 'field'])
    expect(rejected({ from: 'post', aggregate: {}, cursor: 'garbage' }).path).toEqual(['cursor'])
  })
})
