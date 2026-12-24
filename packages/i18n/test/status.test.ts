import {
  createCore,
  defineSchema,
  defineType,
  f,
  LOCAL_ACTOR,
  type TranslationsResult,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import {
  comparedFields,
  countStates,
  documentRows,
  fieldRows,
  filterRows,
  localization,
  statusFromResult,
  textInput,
  translatedTypes,
} from '../src/index.js'
import { i18nStudio } from '../src/studio/index.js'
import { parseRoute } from '../src/studio/TranslationsTool.js'

const schema = defineSchema({
  locales: ['en', 'de', 'fr'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'page',
      localized: true,
      fields: { title: f.string().required(), intro: f.string().studio({ multiline: true }), n: f.number() },
    }),
    defineType({
      name: 'settings',
      fields: {
        siteName: f.string().required().localized(),
        tagline: f.string().localized(),
        launch: f.date(),
      },
    }),
    defineType({ name: 'person', fields: { name: f.string() } }),
  ],
})
const manifest = schema.toJSON()
const type = (name: string) => manifest.types.find((entry) => entry.name === name)!
const as = { actor: LOCAL_ACTOR }
const tick = () => new Promise((resolve) => setTimeout(resolve, 3))

async function project() {
  const core = createCore({ schema, store: memoryStore() })
  await core.call('documents.create', { type: 'page', id: 'about', document: { title: 'About' } }, as)
  await core.call(
    'documents.createTranslation',
    { id: 'about', locale: 'de', document: { title: 'Über' } },
    as,
  )
  await core.call('documents.create', { type: 'page', id: 'pricing', document: { title: 'Pricing' } }, as)
  await core.call(
    'documents.create',
    {
      type: 'settings',
      id: 'site',
      document: { siteName: { en: 'Acme', de: 'Acme' }, tagline: { en: 'Things' } },
    },
    as,
  )
  return core
}

describe('the schema', () => {
  it('says how each type is translated', () => {
    expect(localization(type('page'))).toBe('document')
    expect(localization(type('settings'))).toBe('field')
    expect(localization(type('person'))).toBe('none')
    expect(translatedTypes(manifest).map((entry) => entry.name)).toEqual(['page', 'settings'])
    expect(comparedFields(type('settings'))).toEqual(['siteName', 'tagline'])
    expect(comparedFields(type('page'))).toEqual(['title', 'intro', 'n'])
  })

  it('has nothing to translate with one locale', () => {
    expect(translatedTypes({ ...manifest, locales: ['en'] })).toEqual([])
  })

  it('edits plain strings in place, in one line or several', () => {
    expect(textInput(type('page').fields.title!)).toBe('line')
    expect(textInput(type('page').fields.intro!)).toBe('multiline')
    expect(textInput(type('page').fields.n!)).toBeNull()
  })
})

describe('a document translated per document', () => {
  it('reads the state of each locale from documents.translations', async () => {
    const core = await project()
    await tick()
    await core.call(
      'documents.patch',
      { id: 'about', patch: [{ set: { path: ['title'], value: 'About us' } }] },
      as,
    )
    const result = (await core.call('documents.translations', { id: 'about-de' }, as)) as TranslationsResult
    const states = statusFromResult(result)
    expect(states.map((entry) => [entry.locale, entry.state])).toEqual([
      ['en', 'source'],
      ['de', 'stale'],
      ['fr', 'missing'],
    ])
    expect(states[1]).toMatchObject({ id: 'about-de', draft: true })
  })

  it('groups versions into rows by translation key', async () => {
    const core = await project()
    const page = (await core.call(
      'documents.query',
      {
        from: 'page',
        perspective: 'draft',
        select: { _id: true, _locale: true, _translationKey: true, _updatedAt: true, title: true },
      },
      as,
    )) as { items: Record<string, unknown>[] }
    const rows = documentRows(manifest, type('page'), page.items)
    expect(rows.map((row) => [row.id, row.title, row.locales.map((entry) => entry.state)])).toEqual([
      ['about', 'About', ['source', 'done', 'missing']],
      ['pricing', 'Pricing', ['source', 'missing', 'missing']],
    ])
    expect(rows[0]!.locales[1]).toMatchObject({ id: 'about-de', draft: true })
  })
})

describe('a document with localised fields', () => {
  it('lists the empty fields of each locale', async () => {
    const core = await project()
    const result = (await core.call('documents.translations', { id: 'site' }, as)) as TranslationsResult
    expect(statusFromResult(result)).toEqual([
      { locale: 'en', state: 'source', missingFields: [] },
      { locale: 'de', state: 'partial', missingFields: ['tagline'] },
      { locale: 'fr', state: 'missing', missingFields: ['siteName', 'tagline'] },
    ])
  })

  it('makes the same rows from a query', async () => {
    const core = await project()
    const page = (await core.call(
      'documents.query',
      { from: 'settings', perspective: 'draft', select: { _id: true, siteName: true, tagline: true } },
      as,
    )) as { items: Record<string, unknown>[] }
    const [row] = fieldRows(manifest, type('settings'), page.items)
    expect(row!.title).toBe('Acme')
    expect(row!.locales.map((entry) => entry.state)).toEqual(['source', 'partial', 'missing'])
  })
})

describe('the screen', () => {
  const rows = documentRows(manifest, type('page'), [
    { _id: 'a', _locale: 'en', _translationKey: 'a', _updatedAt: '2026-01-02', title: 'A' },
    { _id: 'a-de', _locale: 'de', _translationKey: 'a', _updatedAt: '2026-01-01', title: 'A' },
    { _id: 'a-fr', _locale: 'fr', _translationKey: 'a', _updatedAt: '2026-01-03', title: 'A' },
    { _id: 'b', _locale: 'en', _translationKey: 'b', _updatedAt: '2026-01-01', title: 'B' },
    { _id: 'b-de', _locale: 'de', _translationKey: 'b', _updatedAt: '2026-01-02', title: 'B' },
    { _id: 'b-fr', _locale: 'fr', _translationKey: 'b', _updatedAt: '2026-01-02', title: 'B' },
  ])

  it('filters to what needs work, in one language or any', () => {
    expect(rows.map((row) => row.locales.map((entry) => entry.state))).toEqual([
      ['source', 'stale', 'done'],
      ['source', 'done', 'done'],
    ])
    expect(filterRows(rows, 'todo').map((row) => row.id)).toEqual(['a'])
    expect(filterRows(rows, 'stale', 'fr')).toEqual([])
    expect(filterRows(rows, 'missing')).toEqual([])
    expect(filterRows(rows, 'all')).toHaveLength(2)
    expect(countStates(rows).de).toEqual({ source: 0, done: 1, stale: 1, partial: 0, missing: 0 })
  })

  it('keeps its filter and language in the address', () => {
    expect(parseRoute('')).toEqual({ filter: 'todo' })
    expect(parseRoute('missing/de')).toEqual({ filter: 'missing', locale: 'de' })
    expect(parseRoute('nonsense')).toEqual({ filter: 'todo' })
  })
})

describe('the Studio plugin', () => {
  it('puts the tab on translated types when given the schema', () => {
    const plugin = i18nStudio({ schema })
    expect(plugin.name).toBe('i18n')
    expect(plugin.views.translations).toMatchObject({ title: 'i18n.title', types: ['page', 'settings'] })
    expect(plugin.strings.en?.['i18n.title']).toBe('Translations')
    expect(plugin.tools.translations?.title).toBe('i18n.title')
    expect(i18nStudio().views.translations?.types).toBeUndefined()
    expect(i18nStudio({ types: ['page'] }).views.translations?.types).toEqual(['page'])
  })
})
