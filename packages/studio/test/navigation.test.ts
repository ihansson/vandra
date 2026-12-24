import type { TypeManifest } from '@vandracms/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relativeTime, rowMeta, rowState } from '../src/ui/list.js'
import {
  addRecent,
  clearRecents,
  docRoute,
  EMPTY_TRAIL,
  fieldRoute,
  nextTrail,
  parseRoute,
  RECENT_LIMIT,
  readRecents,
  writeRecents,
} from '../src/ui/navigation.js'

describe('routes', () => {
  it('reads every route the shell draws', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home' })
    expect(parseRoute('/type/post')).toEqual({ kind: 'type', type: 'post' })
    expect(parseRoute('/new/post/de/abc')).toEqual({
      kind: 'new',
      type: 'post',
      locale: 'de',
      key: 'new:post:abc',
    })
    expect(parseRoute('/new/post/-/abc')).toEqual({ kind: 'new', type: 'post', key: 'new:post:abc' })
    expect(parseRoute('/doc/a')).toEqual({ kind: 'doc', id: 'a', view: 'edit' })
    expect(parseRoute('/doc/a/history')).toEqual({ kind: 'doc', id: 'a', view: 'history' })
    // A field to open, as a click on the preview page asks for it. A path that cannot be read is ignored.
    const field = ['body', { _key: 'b1' }, 'children', { _key: 's1' }, 'text']
    expect(fieldRoute('a', field)).toBe(`/doc/a/edit/${encodeURIComponent(JSON.stringify(field))}`)
    expect(parseRoute(fieldRoute('a', field))).toEqual({ kind: 'doc', id: 'a', view: 'edit', field })
    expect(parseRoute('/doc/a/edit/nope')).toEqual({ kind: 'doc', id: 'a', view: 'edit' })
    expect(parseRoute(`/doc/a/edit/${encodeURIComponent('[1]')}`)).toEqual({
      kind: 'doc',
      id: 'a',
      view: 'edit',
    })
    expect(parseRoute('/doc/a/used-by')).toEqual({ kind: 'doc', id: 'a', view: 'used-by' })
    expect(parseRoute('/doc/a/problems')).toEqual({ kind: 'doc', id: 'a', view: 'problems' })
    expect(parseRoute('/doc/a/view/translations')).toEqual({
      kind: 'doc',
      id: 'a',
      view: 'plugin',
      plugin: 'translations',
    })
    expect(parseRoute('/media')).toEqual({ kind: 'media' })
    expect(parseRoute('/drafts')).toEqual({ kind: 'drafts' })
    expect(parseRoute('/tool/seo')).toEqual({ kind: 'tool', tool: 'seo', rest: '' })
    expect(parseRoute('/tool/seo/a/b')).toEqual({ kind: 'tool', tool: 'seo', rest: 'a/b' })
    expect(parseRoute('/doc/a/nonsense').kind).toBe('unknown')
  })

  it('writes the routes it reads', () => {
    for (const route of [docRoute('a b'), docRoute('a', 'history'), docRoute('a', { plugin: 'x' })]) {
      const parsed = parseRoute(route)
      expect(parsed.kind).toBe('doc')
    }
    expect(parseRoute(docRoute('a b'))).toEqual({ kind: 'doc', id: 'a b', view: 'edit' })
  })
})

describe('the trail of opened references', () => {
  it('adds a step for a move from one document to another made inside the document', () => {
    const one = nextTrail(EMPTY_TRAIL, '/doc/a', '/doc/b', true)
    expect(one.steps).toEqual(['/doc/a'])
    const two = nextTrail(one, '/doc/b', '/doc/c/history', true)
    expect(two.steps).toEqual(['/doc/a', '/doc/b'])
    // Back in the browser, to the route the last step left.
    expect(nextTrail(two, '/doc/c/history', '/doc/b', false).steps).toEqual(['/doc/a'])
  })

  it('keeps the trail across views of one document, and clears it for any other move', () => {
    const one = nextTrail(EMPTY_TRAIL, '/doc/a', '/doc/b', true)
    expect(nextTrail(one, '/doc/b', '/doc/b/history', true)).toBe(one)
    expect(nextTrail(one, '/doc/b', '/doc/c', false)).toEqual(EMPTY_TRAIL)
    expect(nextTrail(one, '/doc/b', '/type/post', true)).toEqual(EMPTY_TRAIL)
  })
})

describe('recent documents', () => {
  it('keeps each once, newest first, up to the limit', () => {
    let recents = addRecent([], { id: 'a', type: 'post', title: 'A' })
    recents = addRecent(recents, { id: 'b', type: 'post', title: 'B' })
    recents = addRecent(recents, { id: 'a', type: 'post', title: 'A again' })
    expect(recents.map((r) => r.title)).toEqual(['A again', 'B'])
    for (let n = 0; n < 20; n++) recents = addRecent(recents, { id: `x${n}`, type: 'post', title: '' })
    expect(recents).toHaveLength(RECENT_LIMIT)
  })

  describe('in the browser', () => {
    afterEach(() => vi.unstubAllGlobals())
    const browser = () => {
      const kept = new Map<string, string>()
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (key: string) => kept.get(key) ?? null,
          setItem: (key: string, value: string) => void kept.set(key, value),
          removeItem: (key: string) => void kept.delete(key),
        },
      })
      return kept
    }

    it('are kept for the person who opened them and nobody else', () => {
      const kept = browser()
      writeRecents('github:1', [{ id: 'a', type: 'post', title: 'Unpublished plans' }])
      expect(readRecents('github:1')).toEqual([{ id: 'a', type: 'post', title: 'Unpublished plans' }])
      // Someone else on the same computer sees nothing, and the list is gone.
      expect(readRecents('github:2')).toEqual([])
      expect(kept.size).toBe(0)
    })

    it('are forgotten when cleared, and a list in the old form is not read', () => {
      const kept = browser()
      writeRecents('github:1', [{ id: 'a', type: 'post', title: 'A' }])
      clearRecents()
      expect(readRecents('github:1')).toEqual([])
      kept.set('vandra.studio.recent', JSON.stringify([{ id: 'a', type: 'post', title: 'A' }]))
      expect(readRecents('github:1')).toEqual([])
    })
  })
})

describe('document list rows', () => {
  const type = { name: 'post', fields: {}, studio: {} } as unknown as TypeManifest
  it('tell a draft from a published document with changes', () => {
    const published = new Set(['b'])
    expect(rowState({ _id: 'a', _type: 'post', _status: 'draft' }, published)).toBe('draft')
    expect(rowState({ _id: 'b', _type: 'post', _status: 'draft' }, published)).toBe('changed')
    expect(rowState({ _id: 'c', _type: 'post', _status: 'published' }, published)).toBe('published')
  })

  it('say when a document changed, in words', () => {
    const now = Date.parse('2026-12-15T12:00:00Z')
    expect(relativeTime('2026-12-15T11:59:50Z', now)).toBe('just now')
    expect(relativeTime('2026-12-15T11:30:00Z', now)).toBe('30 min ago')
    expect(relativeTime('2026-12-15T09:00:00Z', now)).toBe('3 h ago')
    expect(relativeTime('2026-12-13T12:00:00Z', now)).toBe('2 days ago')
    expect(relativeTime(undefined, now)).toBe('')
  })

  it('use the subtitle hint, then the list columns, for the second line', () => {
    const row = { _id: 'a', _type: 'post', excerpt: 'Short', status: 'done', _updatedAt: '' }
    expect(rowMeta({ ...type, studio: { subtitle: 'excerpt' } }, row)).toBe('Short')
    expect(
      rowMeta({ ...type, studio: { columns: [{ field: 'status' }, { field: '_updatedAt' }] } }, row),
    ).toBe('done')
  })
})
