import { defineSchema, defineType, f, type Query } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { postgres, sqlite, type TableNames } from '../src/dialect.js'
import { searchTokens, translate, Untranslatable } from '../src/query.js'
import { join, lit, numbered, sql } from '../src/sql.js'

const names: TableNames = { documents: 'd', refs: 'r', history: 'h', meta: 'm', search: 's' }
const schema = defineSchema({
  locales: ['en', 'de'],
  types: [
    defineType({
      name: 'post',
      fields: {
        title: f.string(),
        rank: f.number(),
        author: f.reference('person'),
        intro: f.string().localized(),
      },
    }),
    defineType({ name: 'person', fields: { name: f.string() } }),
  ],
})
const run = (q: Query, withSchema = true, search = true) =>
  translate(sqlite, names, withSchema ? schema : undefined, q, { search })

describe('the statement builder', () => {
  it('keeps text and parameters in step through nesting', () => {
    const inner = sql`b = ${2} AND c = ${'x'}`
    const whole = sql`SELECT * FROM t WHERE a = ${1} AND (${inner}) AND ${join([sql`d = ${4}`, sql`e = ${5}`], ' OR ')}`
    expect(whole.text).toBe('SELECT * FROM t WHERE a = ? AND (b = ? AND c = ?) AND d = ? OR e = ?')
    expect(whole.params).toEqual([1, 2, 'x', 4, 5])
  })

  it('quotes a literal, and numbers placeholders outside quotes only', () => {
    expect(lit("it's").text).toBe("'it''s'")
    expect(numbered(`a = ? AND b = '?' AND "c?" = ? AND d = 'x''?'`)).toBe(
      `a = $1 AND b = '?' AND "c?" = $2 AND d = 'x''?'`,
    )
  })
})

describe('what is handed back to core', () => {
  const cases: Array<[string, Query, boolean?, boolean?]> = [
    ['a filter through a reference', { from: 'post', where: { author: { name: 'Ada' } } }],
    ['a field the schema does not have', { from: 'post', where: { nothing: 1 } }],
    ['a value of the wrong type', { from: 'post', where: { rank: 'high' } }],
    ['an operator that does not exist', { from: 'post', where: { title: { like: 'a%' } } }],
    ['a comparison on a list value', { from: 'post', where: { rank: { in: 3 } } } as unknown as Query],
    ['$and below the top level', { from: 'post', where: { title: { $and: [] } } } as unknown as Query],
    ['_status outside the draft perspective', { from: 'post', where: { _status: 'draft' } }],
    [
      '_status anywhere but the top',
      { from: 'post', perspective: 'draft', where: { $or: [{ _status: 'draft' }] } },
    ],
    ['a content filter without the schema', { from: 'post', where: { title: 'A' } }, false],
    ['an order on content without the schema', { from: 'post', orderBy: [{ field: 'title' }] }, false],
    ['a locale without the schema', { from: 'post', locale: { code: 'en' } }, false],
    ['search when the store keeps no index', { from: 'post', search: 'a' }, true, false],
    ['a cursor it did not issue', { from: 'post', cursor: 'bm9wZQ' }],
    ['a cursor with an offset', { from: 'post', cursor: 'x', offset: 2 }],
    ['a limit that is not a whole number', { from: 'post', limit: 1.5 }],
    [
      'an order on a field one of the types lacks',
      { from: ['post', 'person'], orderBy: [{ field: 'title' }] },
    ],
  ]
  for (const [what, q, withSchema, search] of cases)
    it(what, () => {
      expect(() => run(q, withSchema, search)).toThrow(Untranslatable)
    })

  it('but not a read rule for another type, which sits behind _type', () => {
    const where = {
      $or: [{ $and: [{ _type: 'post' }, { title: 'A' }] }, { $and: [{ _type: 'person' }, { name: 'Ada' }] }],
    }
    const built = run({ from: ['post', 'person'], where })
    expect(built.rows.params).toEqual(expect.arrayContaining(['post', 'person', 'A', 'Ada']))
    // The same filter with nothing to guard the other type's field cannot be read for both.
    expect(() =>
      run({ from: ['post', 'person'], where: { $or: [{ title: 'A' }, { name: 'Ada' }] } }),
    ).toThrow(Untranslatable)
  })
})

describe('what it writes', () => {
  it('passes every value as a parameter, never as text', () => {
    const hostile = "'; DROP TABLE d; --"
    const built = run({
      from: 'post',
      where: {
        title: { in: [hostile], contains: hostile, startsWith: hostile },
        _id: hostile,
        author: hostile,
      },
      search: hostile,
    })
    expect(built.rows.text).not.toContain('DROP')
    expect(built.rows.params.filter((value) => String(value).includes('DROP')).length).toBeGreaterThanOrEqual(
      5,
    )
  })

  it('reads one row more than the page, and counts only when asked', () => {
    expect(run({ from: 'post', limit: 10 }).rows.text).toMatch(/LIMIT 11$/)
    expect(run({ from: 'post', limit: 10, offset: 5 }).rows.text).toMatch(/LIMIT 11 OFFSET 5$/)
    expect(run({ from: 'post' }).count).toBeUndefined()
    expect(run({ from: 'post', count: true }).count?.text).toContain('COUNT(*)')
    expect(
      translate(postgres, names, schema, { from: 'post', offset: 5 }, { search: true }).rows.text,
    ).toMatch(/ORDER BY q\.id OFFSET 5$/)
  })

  it('splits a search into words of letters and digits', () => {
    expect(searchTokens('  Zebra-crossing "x" 日本 ')).toEqual(['zebra', 'crossing', 'x', '日本'])
    expect(searchTokens('"*)(')).toEqual([])
  })
})
