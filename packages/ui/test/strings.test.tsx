import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  checkCatalogues,
  createStrings,
  localeChain,
  mergeCatalogues,
  placeholders,
  pseudoCatalogue,
  withEnglish,
} from '../src/strings.js'

/** ICU spaces (no-break, narrow) as plain ones. */
const plain = (text: string) => text.replace(/\s/g, ' ')

describe('strings', () => {
  const catalogues = {
    en: {
      'a.hello': 'Hello {name}',
      'a.drafts': { one: '{count} draft', other: '{count} drafts' },
      'a.changed': { zero: 'Nothing changed', one: '{count} changed', other: '{count} changed' },
      'a.only': 'English only',
      'a.link': 'Open {link}, then come back.',
    },
    sv: { 'a.hello': 'Hej {name}', 'a.drafts': { one: '{count} utkast', other: '{count} utkast' } },
    'pt-BR': { 'a.hello': 'Olá {name}' },
  }

  it('fills placeholders and picks plural forms', () => {
    const en = createStrings('en', catalogues)
    expect(en.t('a.hello', { name: 'Ada' })).toBe('Hello Ada')
    expect(en.t('a.drafts', { count: 1 })).toBe('1 draft')
    expect(en.t('a.drafts', { count: 1200 })).toBe('1,200 drafts')
    expect(en.t('a.changed', { count: 0 })).toBe('Nothing changed')
  })

  it('falls back from a region to its language, then to English', () => {
    expect(localeChain('pt-br')).toEqual(['pt-BR', 'pt', 'en'])
    const sv = createStrings('sv-FI', catalogues)
    expect(sv.t('a.hello', { name: 'Ada' })).toBe('Hej Ada')
    expect(sv.t('a.only')).toBe('English only')
    expect(plain(sv.t('a.drafts', { count: 1200 }))).toBe('1 200 utkast')
    expect(createStrings('pt-BR', catalogues).t('a.hello', { name: 'Ada' })).toBe('Olá Ada')
  })

  it('shows an unknown name as itself', () => {
    expect(createStrings('en', catalogues).t('a.nope')).toBe('a.nope')
  })

  it('puts React elements into a message with rich', () => {
    const html = renderToString(
      <p>{createStrings('en', catalogues).rich('a.link', { link: <a href="/x">it</a> })}</p>,
    )
    expect(html).toBe('<p>Open <a href="/x">it</a>, then come back.</p>')
  })

  it('formats dates, numbers and lists in the locale', () => {
    const sv = createStrings('sv', catalogues)
    expect(sv.list(['a', 'b', 'c'], 'disjunction')).toBe('a, b eller c')
    expect(plain(sv.number(0.5, { style: 'percent' }))).toBe('50 %')
    expect(
      createStrings('en', catalogues).date('2026-12-16T12:00:00Z', { dateStyle: 'medium', timeZone: 'UTC' }),
    ).toBe('Dec 16, 2026')
  })

  it('checks and merges catalogues', () => {
    expect(() => checkCatalogues({ 'not a locale!': {} }, 'test')).toThrow(/is not a locale/)
    expect(() => checkCatalogues({ sv: { x: 3 } }, 'test')).toThrow(/must be a string, or plural forms/)
    expect(() => checkCatalogues({ sv: { x: { one: 'a' } } }, 'test')).toThrow(/plural forms/)
    expect(Object.keys(checkCatalogues({ 'pt-br': {} }, 'test'))).toEqual(['pt-BR'])
    expect(mergeCatalogues({ en: { a: '1', b: '2' } }, { en: { b: '3' } })).toEqual({
      en: { a: '1', b: '3' },
    })
    expect([...placeholders({ one: '{count} x', other: '{count} {name}' })].sort()).toEqual(['count', 'name'])
  })

  it('pseudo-translates, keeping placeholders', () => {
    expect(pseudoCatalogue({ a: 'Open {name}', b: { one: 'one', other: '{count} more' } })).toEqual({
      a: '⟦Ópén {name}⟧',
      b: { one: '⟦óné⟧', other: '⟦{count} móré⟧' },
    })
  })

  it('puts a plugin’s English under the strings, keeping translations', () => {
    const strings = createStrings('sv', { en: { 'p.a': 'A', 'p.b': 'B' }, sv: { 'p.a': 'Å' } })
    expect(withEnglish(strings, { 'p.a': 'A', 'p.b': 'B' })).toBe(strings)
    const more = withEnglish(strings, { 'p.a': 'A', 'p.c': 'C {n}' })
    expect(more.t('p.a')).toBe('Å')
    expect(more.t('p.c', { n: 'x' })).toBe('C x')
    expect(more.locale).toBe('sv')
  })
})
