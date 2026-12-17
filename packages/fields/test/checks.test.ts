import { describe, expect, it } from 'vitest'
import { checkColour, checkSlug, checkUrl, normalizeColour, slugify } from '../src/index.js'

describe('slugify', () => {
  it.each([
    ['Hello World', 'hello-world'],
    ['  Über uns & Team! ', 'uber-uns-and-team'],
    ['Smörgåsbord på Ærø', 'smorgasbord-pa-aero'],
    ['Straße', 'strasse'],
    ['Crème brûlée — 2024', 'creme-brulee-2024'],
    ['already-a-slug', 'already-a-slug'],
    ['a___b---c', 'a-b-c'],
    ['日本語', ''],
  ])('%s → %s', (input, out) => {
    expect(slugify(input)).toBe(out)
  })

  it('keeps / between parts with segments', () => {
    expect(slugify('Docs / Getting Started/', { segments: true })).toBe('docs/getting-started')
    expect(slugify('Docs / Getting Started')).toBe('docs-getting-started')
  })

  it('cuts a long slug at a hyphen', () => {
    expect(slugify('the quick brown fox jumps', { maxLength: 18 })).toBe('the-quick-brown')
    expect(slugify('abcdefghijklmnopqrstuvwxyz', { maxLength: 10 })).toBe('abcdefghij')
    expect(slugify('ab-cdefghijklmnop', { maxLength: 10 })).toBe('ab-cdefghi')
  })

  it('always gives a slug checkSlug accepts, or nothing', () => {
    for (const input of ['Hello', '-x-', 'A/B', '..', 'Ça va?', 'x'.repeat(200)]) {
      const out = slugify(input, { maxLength: 96 })
      if (out) expect(checkSlug(out, { maxLength: 96 })).toBeUndefined()
    }
  })
})

describe('slugs in any script', () => {
  const unicode = { unicode: true }
  it('keeps letters and digits as written, lowercase and composed', () => {
    for (const [input, out] of [
      ['Привет, мир!', 'привет-мир'],
      ['Γειά σου Κόσμε', 'γειά-σου-κόσμε'],
      ['你好，世界', '你好-世界'],
      ['مرحبا بالعالم', 'مرحبا-بالعالم'],
      ['नमस्ते दुनिया', 'नमस्ते-दुनिया'],
      ['Über uns & Team!', 'über-uns-team'],
      ['Cafe\u0301 2', 'café-2'],
      ['Ｆｕｌｌ　ｗｉｄｔｈ', 'full-width'],
      ['--- !!! ---', ''],
    ] as const) {
      expect(slugify(input, unicode)).toBe(out)
      if (out) expect(checkSlug(out, unicode)).toBeUndefined()
    }
    expect(slugify('Документы / Начало', { unicode: true, segments: true })).toBe('документы/начало')
  })

  it('is off unless asked for', () => {
    expect(slugify('Привет, мир!')).toBe('')
    expect(checkSlug('привет-мир')).toBeTypeOf('string')
  })

  it('refuses capitals, a decomposed form, marks alone and anything that is not a letter or digit', () => {
    for (const bad of ['Привет', 'cafe\u0301', '\u0301a', 'a--b', '-a', 'a b', 'a_b', 'a.b', '😀', 'a/b'])
      expect(checkSlug(bad, unicode), bad).toBeTypeOf('string')
    expect(checkSlug('a/б', { unicode: true, segments: true })).toBeUndefined()
  })

  it('counts and cuts by character, never through one', () => {
    expect(checkSlug('𠮷𠮷𠮷', { unicode: true, maxLength: 3 })).toBeUndefined()
    expect(checkSlug('𠮷𠮷𠮷𠮷', { unicode: true, maxLength: 3 })).toBeTypeOf('string')
    expect(slugify('𠮷𠮷𠮷𠮷', { unicode: true, maxLength: 3 })).toBe('𠮷𠮷𠮷')
    expect(slugify('привет мир всем', { unicode: true, maxLength: 12 })).toBe('привет-мир')
  })
})

describe('checkSlug', () => {
  it('accepts slugs and refuses the rest', () => {
    expect(checkSlug('hello-world')).toBeUndefined()
    expect(checkSlug('a1')).toBeUndefined()
    for (const bad of ['Hello', 'hello world', '-a', 'a-', 'a--b', 'a/b', 'å', ''])
      expect(checkSlug(bad)).toBeTypeOf('string')
    expect(checkSlug('a/b-c', { segments: true })).toBeUndefined()
    expect(checkSlug('a//b', { segments: true })).toBeTypeOf('string')
    expect(checkSlug('/a', { segments: true })).toBeTypeOf('string')
    expect(checkSlug('abcdef', { maxLength: 5 })).toMatch(/at most 5/)
  })
})

describe('colours', () => {
  it('checks the stored form', () => {
    expect(checkColour('#1f5fd0')).toBeUndefined()
    expect(checkColour('#1F5FD0')).toMatch(/lowercase/)
    expect(checkColour('#1f5fd080')).toBeTypeOf('string')
    expect(checkColour('#1f5fd080', { alpha: true })).toBeUndefined()
    for (const bad of ['1f5fd0', '#fff', 'red', 'rgb(0,0,0)', '#1f5fd0 '])
      expect(checkColour(bad)).toBeTypeOf('string')
  })

  it('normalises what is typed', () => {
    expect(normalizeColour('F00')).toBe('#ff0000')
    expect(normalizeColour(' #ABCDEF ')).toBe('#abcdef')
    expect(normalizeColour('#f008')).toBeUndefined()
    expect(normalizeColour('#f008', { alpha: true })).toBe('#ff000088')
    expect(normalizeColour('#ff0000ff')).toBe('#ff0000')
    expect(normalizeColour('#ff00')).toBeUndefined()
    expect(normalizeColour('#12345')).toBeUndefined()
    expect(normalizeColour('blue')).toBeUndefined()
  })
})

describe('checkUrl', () => {
  it('accepts full addresses with an allowed scheme', () => {
    expect(checkUrl('https://example.com')).toBeUndefined()
    expect(checkUrl('http://example.com/a?b=c#d')).toBeUndefined()
    expect(checkUrl('HTTPS://Example.com')).toBeUndefined()
    expect(checkUrl('mailto:hi@example.com')).toMatch(/mailto/)
    expect(checkUrl('mailto:hi@example.com', { schemes: ['mailto'] })).toBeUndefined()
    expect(checkUrl('javascript:alert(1)')).toMatch(/javascript/)
  })

  it('refuses what is not an address', () => {
    for (const bad of [
      'example.com',
      'https://',
      'https:///path',
      'http:example.com',
      ' https://a.b',
      'https://a b.c',
      '',
    ])
      expect(checkUrl(bad)).toBeTypeOf('string')
  })

  it('says what an address is when the value is not one, and names spaces when it is', () => {
    expect(checkUrl('not a url')).toBe('Use a full address, such as https://example.com.')
    expect(checkUrl('see our site', { relative: true })).toMatch(/or a path/)
    expect(checkUrl('https://a b.c')).toBe('Must not contain spaces.')
    expect(checkUrl(' https://a.b')).toBe('Must not contain spaces.')
    expect(checkUrl('/a page', { relative: true })).toBe('Must not contain spaces.')
  })

  it('allows paths only when relative', () => {
    expect(checkUrl('/pricing')).toMatch(/full address/)
    expect(checkUrl('/pricing', { relative: true })).toBeUndefined()
    expect(checkUrl('#team', { relative: true })).toBeUndefined()
    expect(checkUrl('//evil.example', { relative: true })).toBeTypeOf('string')
  })
})
