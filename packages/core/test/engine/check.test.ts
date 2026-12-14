import { describe, expect, it } from 'vitest'
import { checkQuery, isVandraError, type Path } from '../../src/index.js'
import { schema } from '../fixtures/schema.js'

/** The error a query is rejected with. Fails the test when it is accepted. */
function rejected(query: unknown, opts?: { maxDepth?: number }): { message: string; path: Path | undefined } {
  try {
    checkQuery(schema, query, opts)
  } catch (error) {
    if (!isVandraError(error)) throw error
    expect(error.code).toBe('invalid_query')
    return { message: error.message, path: error.path }
  }
  throw new Error(`Expected the query to be rejected: ${JSON.stringify(query)}`)
}

const ok = (query: unknown) => checkQuery(schema, query)

describe('checking a query at runtime', () => {
  it('accepts the spec example and fills in defaults', () => {
    expect(
      ok({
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
        },
        locale: { code: 'de', fallback: ['fr'] },
        limit: 10,
        perspective: 'published',
      }),
    ).toMatchObject({ from: 'person', perspective: 'published', limit: 10 })
    expect(ok({ from: 'post', orderBy: [{ field: 'rating' }] })).toEqual({
      from: 'post',
      orderBy: [{ field: 'rating', direction: 'asc' }],
      perspective: 'published',
    })
  })

  it('rejects things that are not queries', () => {
    expect(rejected(null).path).toEqual([])
    expect(rejected({}).path).toEqual(['from'])
    expect(rejected({ from: [] }).path).toEqual(['from'])
    expect(rejected({ from: 'nope' }).message).toContain('"nope" is not a type')
    expect(rejected({ from: 'post', filter: {} }).path).toEqual(['filter'])
    expect(rejected({ from: 'post', perspective: 'preview' }).path).toEqual(['perspective'])
    expect(rejected({ from: 'post', limit: -1 }).path).toEqual(['limit'])
    expect(rejected({ from: 'post', limit: 1.5 }).path).toEqual(['limit'])
    expect(rejected({ from: 'post', offset: '2' }).path).toEqual(['offset'])
    expect(rejected({ from: 'post', offset: 1, cursor: 'abc' }).path).toEqual(['cursor'])
    expect(rejected({ from: 'post', cursor: 'not a cursor' }).path).toEqual(['cursor'])
    expect(rejected({ from: 'post', count: 'yes' }).path).toEqual(['count'])
    expect(rejected({ from: 'post', search: 3 }).path).toEqual(['search'])
  })

  describe('where', () => {
    it('names the field that does not exist', () => {
      const error = rejected({ from: 'post', where: { titel: 'x' } })
      expect(error.path).toEqual(['where', 'titel'])
      expect(error.message).toBe('"titel" is not a field of "post".')
    })

    it('fits operators to the field kind', () => {
      ok({ from: 'post', where: { title: { contains: 'a', startsWith: 'b', gte: 'a' }, rating: { lt: 4 } } })
      ok({ from: 'post', where: { status: { in: ['idea', 'done'] }, featured: { ne: true } } })
      ok({ from: 'post', where: { body: { exists: true }, blocks: { exists: false }, seo: { title: 'x' } } })
      expect(rejected({ from: 'post', where: { rating: { contains: 4 } } }).message).toBe(
        '"contains" cannot be used on a number field.',
      )
      expect(rejected({ from: 'post', where: { featured: { gt: true } } }).path).toEqual([
        'where',
        'featured',
        'gt',
      ])
      expect(rejected({ from: 'post', where: { title: { like: 'a' } } }).message).toContain(
        'not a filter operator',
      )
      expect(rejected({ from: 'post', where: { body: { eq: 'x' } } }).path).toEqual(['where', 'body', 'eq'])
      expect(rejected({ from: 'post', where: { body: 'x' } }).path).toEqual(['where', 'body'])
      expect(rejected({ from: 'post', where: { title: { exists: 'yes' } } }).path).toEqual([
        'where',
        'title',
        'exists',
      ])
      expect(rejected({ from: 'post', where: { status: { in: 'idea' } } }).path).toEqual([
        'where',
        'status',
        'in',
      ])
    })

    it('fits values to the field kind', () => {
      expect(rejected({ from: 'post', where: { title: 5 } }).message).toBe('Expected a string, got a number.')
      expect(rejected({ from: 'post', where: { rating: '5' } }).path).toEqual(['where', 'rating'])
      expect(rejected({ from: 'post', where: { title: null } }).message).toBe('Expected a string, got null.')
      expect(rejected({ from: 'post', where: { status: 'published' } }).message).toContain(
        'idea, writing, done',
      )
      expect(rejected({ from: 'post', where: { publishedAt: { lte: 'soon' } } }).path).toEqual([
        'where',
        'publishedAt',
        'lte',
      ])
      expect(rejected({ from: 'post', where: { _type: 'nope' } }).path).toEqual(['where', '_type'])
    })

    it('normalises datetimes to the stored form', () => {
      const query = ok({
        from: 'post',
        where: { publishedAt: { lte: '2026-12-14T17:02:11+01:00' }, _createdAt: '2026-01-01' },
      })
      expect(query.where).toEqual({
        publishedAt: { lte: '2026-12-14T16:02:11.000Z' },
        _createdAt: '2026-01-01T00:00:00.000Z',
      })
    })

    it('checks lists', () => {
      ok({
        from: 'post',
        where: { tags: { contains: 'news' }, coAuthors: { contains: 'ada', exists: true } },
      })
      expect(rejected({ from: 'post', where: { tags: 'news' } }).path).toEqual(['where', 'tags'])
      expect(rejected({ from: 'post', where: { tags: { contains: 5 } } }).path).toEqual([
        'where',
        'tags',
        'contains',
      ])
      expect(rejected({ from: 'post', where: { blocks: { contains: 'x' } } }).path).toEqual([
        'where',
        'blocks',
        'contains',
      ])
      expect(rejected({ from: 'post', where: { tags: { eq: 'news' } } }).path).toEqual([
        'where',
        'tags',
        'eq',
      ])
    })

    it('filters through a reference one level deep', () => {
      ok({ from: 'post', where: { author: 'ada' } })
      ok({ from: 'post', where: { author: { name: 'Ada', _id: { exists: true }, employer: 'acme' } } })
      ok({ from: 'post', where: { author: { employer: { _id: { in: ['acme'] } } } } })
      // A reference to several types takes a filter that fits one of them.
      ok({ from: 'post', where: { owner: { legalName: 'Acme Ltd' } } })
      ok({ from: 'post', where: { owner: { name: 'Ada' } } })
      expect(rejected({ from: 'post', where: { author: { employer: { legalName: 'Acme' } } } }).path).toEqual(
        ['where', 'author', 'employer', 'legalName'],
      )
      expect(rejected({ from: 'post', where: { author: { nme: 'Ada' } } }).message).toBe(
        '"nme" is not a field of "person".',
      )
      expect(rejected({ from: 'post', where: { owner: { title: 'x' } } }).path).toEqual([
        'where',
        'owner',
        'title',
      ])
      expect(rejected({ from: 'post', where: { author: { $or: [] } } }).path).toEqual([
        'where',
        'author',
        '$or',
      ])
    })

    it('checks combinators', () => {
      ok({
        from: 'post',
        where: { $or: [{ rating: 5 }, { $not: { status: 'idea' } }], $and: [{ title: 'x' }] },
      })
      expect(rejected({ from: 'post', where: { $or: { rating: 5 } } }).path).toEqual(['where', '$or'])
      expect(rejected({ from: 'post', where: { $or: [{ nope: 1 }] } }).path).toEqual([
        'where',
        '$or',
        '0',
        'nope',
      ])
      expect(rejected({ from: 'post', where: { $nor: [] } }).path).toEqual(['where', '$nor'])
      expect(rejected({ from: 'post', where: { seo: { $not: {} } } }).path).toEqual(['where', 'seo', '$not'])
    })

    it('accepts a filter on several types when it fits at least one', () => {
      ok({ from: ['post', 'page'], where: { slug: 'about' } })
      ok({ from: ['post', 'page'], where: { parent: 'about' } })
      expect(rejected({ from: ['post', 'page'], where: { legalName: 'x' } }).path).toEqual([
        'where',
        'legalName',
      ])
    })
  })

  describe('orderBy', () => {
    it('accepts sortable scalars and the system timestamps', () => {
      ok({ from: 'post', orderBy: [{ field: 'publishedAt', direction: 'desc' }, { field: '_createdAt' }] })
      expect(rejected({ from: 'post', orderBy: [{ field: 'author' }] }).message).toBe(
        '"author" is a reference field, which cannot be ordered by.',
      )
      expect(rejected({ from: 'post', orderBy: [{ field: 'nope' }] }).path).toEqual(['orderBy', '0', 'field'])
      expect(rejected({ from: 'post', orderBy: [{ field: 'title', direction: 'up' }] }).path).toEqual([
        'orderBy',
        '0',
        'direction',
      ])
      expect(rejected({ from: 'post', orderBy: { field: 'title' } }).path).toEqual(['orderBy'])
      expect(rejected({ from: ['post', 'person'], orderBy: [{ field: 'title' }] }).message).toBe(
        '"title" is not a field of "person".',
      )
    })
  })

  describe('select', () => {
    it('accepts fields, wildcards, tags and nested references', () => {
      ok({
        from: 'page',
        select: {
          '*': true,
          _id: true,
          cover: true,
          parent: { title: true, parent: { slug: true } },
          blocks: { '*': true, teamList: { '*': true, members: { name: true, photo: true } }, hero: true },
        },
      })
      ok({
        from: 'post',
        select: {
          seo: { title: true },
          owner: { person: { name: true }, organisation: true },
          body: {
            '*': true,
            callToAction: { page: { slug: true } },
            internalLink: { target: { '*': true } },
          },
        },
      })
    })

    it('rejects what the compiler would reject', () => {
      expect(rejected({ from: 'post', select: { titel: true } }).message).toBe(
        '"titel" is not a field of "post".',
      )
      expect(rejected({ from: 'post', select: true }).path).toEqual(['select'])
      expect(rejected({ from: 'post', select: { title: { en: true } } }).message).toBe(
        'A string field can only be selected whole, with true.',
      )
      expect(rejected({ from: 'post', select: { tags: { a: true } } }).path).toEqual(['select', 'tags'])
      expect(rejected({ from: 'page', select: { cover: { url: true } } }).path).toEqual(['select', 'cover'])
      expect(rejected({ from: 'post', select: { '*': false } }).path).toEqual(['select', '*'])
      expect(rejected({ from: 'post', select: { _id: { x: true } } }).path).toEqual(['select', '_id'])
      expect(rejected({ from: 'post', select: { blocks: { banner: true } } }).message).toContain(
        'hero, quote',
      )
      expect(rejected({ from: 'post', select: { blocks: { hero: { title: true } } } }).path).toEqual([
        'select',
        'blocks',
        'hero',
        'title',
      ])
      expect(rejected({ from: 'post', select: { author: { legalName: true } } }).path).toEqual([
        'select',
        'author',
        'legalName',
      ])
      expect(rejected({ from: 'post', select: { owner: { name: true } } }).message).toContain(
        'keyed by type name',
      )
      expect(rejected({ from: 'post', select: { body: { hero: true } } }).path).toEqual([
        'select',
        'body',
        'hero',
      ])
    })

    it('keys a selection across several types by type name', () => {
      ok({ from: ['post', 'page'], select: { post: { title: true }, '*': true } })
      expect(rejected({ from: ['post', 'page'], select: { title: true } }).path).toEqual(['select', 'title'])
      expect(rejected({ from: ['post', 'page'], select: { person: true } }).path).toEqual([
        'select',
        'person',
      ])
    })

    it('limits how deep references are followed', () => {
      const nest = (levels: number): unknown => (levels === 0 ? { slug: true } : { parent: nest(levels - 1) })
      ok({ from: 'page', select: nest(5) })
      expect(rejected({ from: 'page', select: nest(6) }).message).toBe(
        'This selection follows references more than 5 levels deep.',
      )
      expect(rejected({ from: 'page', select: nest(2) }, { maxDepth: 1 }).path).toEqual([
        'select',
        'parent',
        'parent',
      ])
    })

    it('checks reverse lookups', () => {
      const by = (form: unknown) => ({ from: 'person', select: { posts: { $referencedBy: form } } })
      ok(by({ type: 'post', field: 'author' }))
      ok(by({ type: 'post', field: 'coAuthors', count: true, where: { status: 'done' } }))
      const at = ['select', 'posts', '$referencedBy']
      expect(rejected(by({ type: 'nope', field: 'author' })).path).toEqual([...at, 'type'])
      expect(rejected(by({ type: 'post', field: 'title' })).message).toBe(
        '"title" on "post" is not a reference field.',
      )
      expect(rejected(by({ type: 'page', field: 'parent' })).message).toBe(
        '"parent" on "page" cannot point at a "person".',
      )
      expect(rejected(by({ type: 'post', field: 'author', where: { nope: 1 } })).path).toEqual([
        ...at,
        'where',
        'nope',
      ])
      expect(rejected(by({ type: 'post', field: 'author', select: { nope: true } })).path).toEqual([
        ...at,
        'select',
        'nope',
      ])
      expect(rejected(by({ type: 'post', field: 'author', orderBy: [{ field: 'body' }] })).path).toEqual([
        ...at,
        'orderBy',
        '0',
        'field',
      ])
      expect(rejected(by({ type: 'post', field: 'author', limit: -2 })).path).toEqual([...at, 'limit'])
      expect(rejected(by({ type: 'post', field: 'author', take: 2 })).path).toEqual([...at, 'take'])
      expect(
        rejected({ from: 'person', select: { name: { $referencedBy: { type: 'post', field: 'author' } } } })
          .path,
      ).toEqual(['select', 'name'])
      expect(
        rejected({ from: 'person', select: { _posts: { $referencedBy: { type: 'post', field: 'author' } } } })
          .path,
      ).toEqual(['select', '_posts'])
    })
  })

  describe('locale', () => {
    it('accepts only locales of the schema', () => {
      ok({ from: 'post', locale: { code: 'de', fallback: ['fr'], includeFallback: true } })
      ok({ from: 'post', locale: { code: 'de', fallback: false } })
      expect(rejected({ from: 'post', locale: 'de' }).path).toEqual(['locale'])
      expect(rejected({ from: 'post', locale: { code: 'es' } }).message).toContain('en, de, fr')
      expect(rejected({ from: 'post', locale: { code: 'de', fallback: ['es'] } }).path).toEqual([
        'locale',
        'fallback',
      ])
      expect(rejected({ from: 'post', locale: { code: 'de', fallback: 'fr' } }).path).toEqual([
        'locale',
        'fallback',
      ])
      expect(rejected({ from: 'post', locale: { code: 'de', strict: true } }).path).toEqual([
        'locale',
        'strict',
      ])
    })
  })
})
