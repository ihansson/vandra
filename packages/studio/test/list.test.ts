import type { SchemaManifest, TypeManifest } from '@vandracms/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPublishShortcut, shortcutText } from '../src/ui/commands.js'
import { listEntries, readListView, thumbnailField, writeListView } from '../src/ui/list.js'

const page = { name: 'page', localized: true, fields: {} } as unknown as TypeManifest
const manifest = {
  locales: ['en', 'de', 'fr'],
  defaultLocale: 'en',
  types: [page],
} as unknown as SchemaManifest
const row = (id: string, locale: string, key?: string) => ({
  _id: id,
  _type: 'page',
  _locale: locale,
  ...(key ? { _translationKey: key } : {}),
})

describe('list rows', () => {
  it('puts the language versions of one document in one row, led by the default language', () => {
    const entries = listEntries(
      [row('home-de', 'de', 'home'), row('about', 'en', 'about'), row('home', 'en', 'home')],
      manifest,
      page,
    )
    expect(entries.map((entry) => entry.document._id)).toEqual(['home', 'about'])
    expect(entries[0]?.versions.map((version) => version._locale)).toEqual(['en', 'de'])
  })

  it('leads with the first version when the default language has none', () => {
    const [entry] = listEntries([row('x-fr', 'fr', 'x'), row('x-de', 'de', 'x')], manifest, page)
    expect(entry?.document._id).toBe('x-de')
  })

  it('keeps one row per document for a type not localised', () => {
    const post = { ...page, localized: false } as TypeManifest
    expect(listEntries([row('a', 'en', 'k'), row('b', 'en', 'k')], manifest, post)).toHaveLength(2)
  })

  it('shows the first image field that is not localised', () => {
    const type = {
      fields: {
        file: { kind: 'asset', accept: 'application/pdf' },
        local: { kind: 'asset', localized: true },
        cover: { kind: 'asset', accept: 'image/*' },
        photo: { kind: 'asset' },
      },
    } as unknown as TypeManifest
    expect(thumbnailField(type)).toBe('cover')
    expect(
      thumbnailField({ fields: { title: { kind: 'string' } } } as unknown as TypeManifest),
    ).toBeUndefined()
  })
})

describe('a list as it was left', () => {
  const store = new Map<string, string>()
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    },
  })
  afterEach(() => store.clear())

  it('is kept per type', () => {
    writeListView('post', {
      search: 'hi',
      sort: 'title',
      direction: 'asc',
      filters: { status: 'done' },
      live: true,
    })
    expect(readListView('post')).toEqual({
      search: 'hi',
      sort: 'title',
      direction: 'asc',
      filters: { status: 'done' },
      live: true,
    })
    expect(readListView('page')).toEqual({})
  })

  it('drops what is not of the right shape', () => {
    store.set(
      'vandra.studio.list.post',
      JSON.stringify({ search: 3, direction: 'up', filters: { a: 1, b: 'x' } }),
    )
    expect(readListView('post')).toEqual({ filters: { b: 'x' } })
    store.set('vandra.studio.list.post', '{nope')
    expect(readListView('post')).toEqual({})
  })
})

describe('shortcuts', () => {
  it('are written the platform’s way', () => {
    const names = { ctrl: 'Ctrl', altName: 'Alt' }
    expect(shortcutText('P', { ...names, alt: true }, true)).toBe('⌘⌥P')
    expect(shortcutText('P', { ...names, alt: true }, false)).toBe('Ctrl Alt P')
    expect(shortcutText('K', names, false)).toBe('Ctrl K')
  })

  it('publish is Cmd or Ctrl, Alt and P, read by key position', () => {
    const key = { metaKey: false, ctrlKey: true, altKey: true, shiftKey: false, code: 'KeyP' }
    expect(isPublishShortcut(key)).toBe(true)
    expect(isPublishShortcut({ ...key, ctrlKey: false, metaKey: true })).toBe(true)
    expect(isPublishShortcut({ ...key, altKey: false })).toBe(false)
    expect(isPublishShortcut({ ...key, shiftKey: true })).toBe(false)
    expect(isPublishShortcut({ ...key, code: 'KeyO' })).toBe(false)
  })
})
