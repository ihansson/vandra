import { describe, expect, it } from 'vitest'
import {
  assetKey,
  contentRev,
  generateId,
  generateKey,
  isDate,
  isDatetime,
  isValidId,
  singletonId,
  stableStringify,
  toDatetime,
  translationId,
  VandraError,
} from '../src/index.js'

describe('ids', () => {
  it('accepts lowercase ids and rejects everything that could collide or traverse', () => {
    for (const id of ['hello-world', 'a', '01jf3k7c9e', 'post_1']) expect(isValidId(id)).toBe(true)
    for (const id of ['', 'Hello', '-leading', '../etc', 'a/b', 'a.b', 'a'.repeat(129), 5])
      expect(isValidId(id)).toBe(false)
  })

  it('generates lowercase ULIDs that sort by creation time', () => {
    const early = generateId(1_700_000_000_000)
    const late = generateId(1_800_000_000_000)
    expect(early).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/)
    expect(isValidId(early)).toBe(true)
    expect(early < late).toBe(true)
    expect(generateId()).not.toBe(generateId())
  })

  it('generates keys that avoid the ones taken', () => {
    const key = generateKey()
    expect(key).toMatch(/^[0-9a-z]{8}$/)
    expect(generateKey([key])).not.toBe(key)
  })

  it('derives singleton and translation ids that are valid ids', () => {
    expect(singletonId('settings')).toBe('settings')
    expect(singletonId('homepage', 'de')).toBe('homepage-de')
    expect(isValidId(singletonId('siteSettings', 'pt-BR'))).toBe(true)
    expect(isValidId(singletonId('seo.settings'))).toBe(true)
    expect(translationId('hello-world', 'de')).toBe('hello-world-de')
  })
})

describe('dates', () => {
  it('normalises datetimes to one UTC form', () => {
    expect(toDatetime('2026-12-01T10:30:00+01:00')).toBe('2026-12-01T09:30:00.000Z')
    expect(toDatetime(new Date(0))).toBe('1970-01-01T00:00:00.000Z')
    expect(() => toDatetime('not a date')).toThrow(RangeError)
    expect(isDatetime('2026-12-01T09:30:00.000Z')).toBe(true)
    expect(isDatetime('2026-12-01T09:30:00Z')).toBe(false)
    expect(isDatetime('2026-12-01T10:30:00.000+01:00')).toBe(false)
  })

  it('recognises calendar dates', () => {
    expect(isDate('2026-12-01')).toBe(true)
    expect(isDate('2026-02-30')).toBe(false)
    expect(isDate('2026-12-01T00:00:00.000Z')).toBe(false)
  })
})

describe('revisions and keys', () => {
  it('stringifies with stable key order and drops undefined', () => {
    expect(stableStringify({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[2,{"y":2,"z":1}]},"b":1}',
    )
  })

  it('derives a revision from content, ignoring _rev and key order', () => {
    const rev = contentRev({ _id: 'a', title: 'One', _rev: 'x' })
    expect(rev).toMatch(/^[0-9a-f]{16}$/)
    expect(contentRev({ title: 'One', _rev: 'y', _id: 'a' })).toBe(rev)
    expect(contentRev({ _id: 'a', title: 'Two' })).not.toBe(rev)
  })

  it('builds asset keys from the content hash', () => {
    expect(assetKey('sha256:5d41', 'Team Photo.JPG')).toBe('5d41.jpg')
    expect(assetKey('sha256:5d41')).toBe('5d41')
  })
})

describe('VandraError', () => {
  it('serialises to the one error shape', () => {
    const error = new VandraError('validation', 'Title is required.', {
      path: ['blocks', { _key: 'a1f3' }, 'heading'],
    })
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'validation',
      message: 'Title is required.',
      path: ['blocks', { _key: 'a1f3' }, 'heading'],
    })
  })
})
