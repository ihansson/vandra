import { describe, expect, it } from 'vitest'
import { createQueryApi, type Query, type QueryResponse, referencedBy } from '../src/index.js'
import type { Schema } from './fixtures/schema.js'

function recorder(response: QueryResponse = { items: [] }) {
  const queries: Query[] = []
  const vandra = createQueryApi<Schema>(async (query) => {
    queries.push(query)
    return response
  })
  return { vandra, queries }
}

describe('the query builder', () => {
  it('compiles the spec example to the JSON form', () => {
    const { vandra } = recorder()
    const query = vandra
      .from('post')
      .locale('en')
      .where({ publishedAt: { lte: new Date('2026-12-14T16:02:11.000Z') } })
      .select({ title: true, slug: true, author: { name: true, photo: true } })
      .orderBy('publishedAt', 'desc')
      .limit(10)

    expect(query.toJSON()).toEqual({
      from: 'post',
      locale: { code: 'en' },
      where: { publishedAt: { lte: '2026-12-14T16:02:11.000Z' } },
      select: { title: true, slug: true, author: { name: true, photo: true } },
      orderBy: [{ field: 'publishedAt', direction: 'desc' }],
      limit: 10,
    })
  })

  it('writes reverse references as $referencedBy', () => {
    const { vandra } = recorder()
    const query = vandra
      .from('person')
      .where({ name: { contains: 'Ada' } })
      .select({
        name: true,
        photo: true,
        latestPosts: referencedBy('post', 'author', {
          select: { title: true, slug: true },
          orderBy: ['publishedAt', 'desc'],
          limit: 3,
        }),
        postCount: referencedBy('post', 'author', { count: true }),
      })
    expect(query.toJSON()).toEqual({
      from: 'person',
      where: { name: { contains: 'Ada' } },
      select: {
        name: true,
        photo: true,
        latestPosts: {
          $referencedBy: {
            type: 'post',
            field: 'author',
            select: { title: true, slug: true },
            orderBy: [{ field: 'publishedAt', direction: 'desc' }],
            limit: 3,
          },
        },
        postCount: { $referencedBy: { type: 'post', field: 'author', count: true } },
      },
    })
  })

  it('is immutable and combines repeated where calls', () => {
    const { vandra } = recorder()
    const base = vandra.from(['post', 'page'])
    const filtered = base.where({ slug: 'a' }).where({ _id: { in: ['x', 'y'] } })
    expect(base.toJSON()).toEqual({ from: ['post', 'page'] })
    expect(filtered.toJSON().where).toEqual({ $and: [{ slug: 'a' }, { _id: { in: ['x', 'y'] } }] })
  })

  it('carries locale options, perspective, raw, search and paging', () => {
    const { vandra } = recorder()
    const query = vandra
      .from('page')
      .locale('de', { fallback: ['fr'], includeFallback: true })
      .perspective('draft')
      .raw()
      .search('pricing')
      .offset(20)
      .cursor('abc')
    expect(query.toJSON()).toEqual({
      from: 'page',
      locale: { code: 'de', fallback: ['fr'], includeFallback: true },
      perspective: 'draft',
      raw: true,
      search: 'pricing',
      cursor: 'abc',
    })
    expect(vandra.from('page').locale('de', { fallback: false }).toJSON().locale).toEqual({
      code: 'de',
      fallback: false,
    })
    // `.partial()` is a type-level switch only.
    expect(vandra.from('page').partial().toJSON()).toEqual({ from: 'page' })
  })

  it('runs through the executor when awaited', async () => {
    const { vandra, queries } = recorder({ items: [{ title: 'Hello' }], count: 41, cursor: 'next' })
    const q = vandra.from('post').select({ title: true }).limit(5)

    expect(await q).toEqual([{ title: 'Hello' }])
    expect(await q.first()).toEqual({ title: 'Hello' })
    expect(await q.byId('hello-world')).toEqual({ title: 'Hello' })
    expect(await q.count()).toBe(41)
    expect(await q.page({ count: true })).toEqual({ items: [{ title: 'Hello' }], count: 41, cursor: 'next' })

    expect(queries).toEqual([
      { from: 'post', select: { title: true }, limit: 5 },
      { from: 'post', select: { title: true }, limit: 1 },
      { from: 'post', select: { title: true }, limit: 1, where: { _id: 'hello-world' } },
      { from: 'post', limit: 0, count: true },
      { from: 'post', select: { title: true }, limit: 5, count: true },
    ])
  })

  it('returns null from first() when nothing matches and applies client defaults', async () => {
    const queries: Query[] = []
    const vandra = createQueryApi<Schema, { loc: 'fallback'; raw: false }>(
      async (query) => {
        queries.push(query)
        return { items: [] }
      },
      { locale: { code: 'de' }, perspective: 'draft' },
    )
    expect(await vandra.from('post').first()).toBeNull()
    expect(queries[0]).toEqual({ from: 'post', locale: { code: 'de' }, perspective: 'draft', limit: 1 })
  })
})
