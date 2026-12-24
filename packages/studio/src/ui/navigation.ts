/**
 * Where the Studio is: the hash route read into parts, the trail of
 * documents opened from inside another document (so a reference opens in
 * place and has a way back), and the recently opened documents the command
 * palette lists. Pure apart from the storage helpers, so it is tested
 * without a browser.
 */
import type { Path } from '@vandracms/core'

/** A document view that comes with the Studio. Plugin views are `view/<name>`. */
export type BuiltinView = 'edit' | 'history' | 'used-by' | 'problems'

export type Route =
  | { kind: 'home' }
  | { kind: 'type'; type: string }
  | { kind: 'new'; type: string; locale?: string; key: string }
  | { kind: 'doc'; id: string; view: BuiltinView; plugin?: undefined; field?: Path }
  | { kind: 'doc'; id: string; view: 'plugin'; plugin: string; field?: undefined }
  | { kind: 'media' }
  | { kind: 'drafts' }
  | { kind: 'tool'; tool: string; rest: string }
  | { kind: 'unknown'; route: string }

const VIEWS: readonly string[] = ['history', 'used-by', 'problems']

function decode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** A field path written in a route as JSON, as a preview page's click to edit writes it. */
function fieldOf(part: string): Path | undefined {
  try {
    const path: unknown = JSON.parse(part)
    const ok =
      Array.isArray(path) &&
      path.length > 0 &&
      path.every(
        (segment) =>
          typeof segment === 'string' ||
          (typeof segment === 'object' && segment !== null && typeof segment._key === 'string'),
      )
    return ok ? (path as Path) : undefined
  } catch {
    return undefined
  }
}

/** Read a route such as `/doc/abc/history` (the hash without its `#`). */
export function parseRoute(route: string): Route {
  const [, section = '', ...rest] = route.split('/')
  const parts = rest.map(decode)
  const [first, second, third] = parts
  if (section === '') return { kind: 'home' }
  if (section === 'type' && first) return { kind: 'type', type: first }
  if (section === 'new' && first)
    return {
      kind: 'new',
      type: first,
      ...(second && second !== '-' ? { locale: second } : {}),
      key: `new:${first}:${third ?? ''}`,
    }
  if (section === 'doc' && first) {
    if (second === 'edit' && third) {
      const field = fieldOf(third)
      return field
        ? { kind: 'doc', id: first, view: 'edit', field }
        : { kind: 'doc', id: first, view: 'edit' }
    }
    if (second === undefined || second === '' || second === 'edit')
      return { kind: 'doc', id: first, view: 'edit' }
    if (second === 'view' && third) return { kind: 'doc', id: first, view: 'plugin', plugin: third }
    if (VIEWS.includes(second)) return { kind: 'doc', id: first, view: second as BuiltinView }
  }
  if (section === 'media' && parts.length === 0) return { kind: 'media' }
  if (section === 'drafts' && parts.length === 0) return { kind: 'drafts' }
  if (section === 'tool' && first) return { kind: 'tool', tool: first, rest: rest.slice(1).join('/') }
  return { kind: 'unknown', route }
}

/** The route that opens a document at one field. */
export function fieldRoute(id: string, field: Path): string {
  return `${docRoute(id)}/edit/${encodeURIComponent(JSON.stringify(field))}`
}

/** The route of one view of a document. */
export function docRoute(id: string, view: BuiltinView | { plugin: string } = 'edit'): string {
  const base = `/doc/${encodeURIComponent(id)}`
  if (typeof view === 'object') return `${base}/view/${encodeURIComponent(view.plugin)}`
  return view === 'edit' ? base : `${base}/${view}`
}

/** A link that starts a new document. The last part keeps two new documents of one type apart. */
export function newRoute(type: string, locale?: string): string {
  return `/new/${type}/${locale ?? '-'}/${Date.now().toString(36)}`
}

/** The id of the document a route shows, if it shows one. */
export function routeDocument(route: string): string | undefined {
  const parsed = parseRoute(route)
  return parsed.kind === 'doc' ? parsed.id : undefined
}

/**
 * The documents opened from inside other documents, oldest first, each
 * with the route it was left at. Moving from one document to another by a
 * link inside the document region adds a step; going back in the browser
 * to the route before removes one; any other move clears it.
 */
export interface Trail {
  steps: string[]
}

export const EMPTY_TRAIL: Trail = { steps: [] }

/**
 * The trail after a move from `from` to `to`. `inDocument` says the move
 * started from a click inside the document region, such as on a reference.
 */
export function nextTrail(trail: Trail, from: string, to: string, inDocument: boolean): Trail {
  if (from === to) return trail
  const last = trail.steps.at(-1)
  // Back to the document the trail last left: one step back.
  if (last !== undefined && last === to) return { steps: trail.steps.slice(0, -1) }
  const fromDoc = routeDocument(from)
  const toDoc = routeDocument(to)
  // Another view of the same document keeps the trail as it is.
  if (fromDoc !== undefined && fromDoc === toDoc) return trail
  if (inDocument && fromDoc !== undefined && toDoc !== undefined) return { steps: [...trail.steps, from] }
  return EMPTY_TRAIL
}

/** A document opened recently, for the command palette. */
export interface Recent {
  id: string
  type: string
  title: string
}

export const RECENT_LIMIT = 8

/** Put a document at the front of the recent list, once. */
export function addRecent(recents: readonly Recent[], entry: Recent): Recent[] {
  return [entry, ...recents.filter((recent) => recent.id !== entry.id)].slice(0, RECENT_LIMIT)
}

const RECENT_KEY = 'vandra.studio.recent'

/**
 * The recent documents of `actor`, kept in this browser. A list another
 * person left behind is not read, and is removed, so titles of unpublished
 * documents do not pass from one person to the next on a shared computer.
 */
export function readRecents(actor: string): Recent[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? 'null') as {
      actor?: unknown
      items?: unknown
    } | null
    if (value === null) return []
    if (typeof value !== 'object' || value.actor !== actor || !Array.isArray(value.items)) {
      clearRecents()
      return []
    }
    return value.items.filter(
      (entry): entry is Recent =>
        typeof entry?.id === 'string' && typeof entry?.type === 'string' && typeof entry?.title === 'string',
    )
  } catch {
    return []
  }
}

export function writeRecents(actor: string, recents: readonly Recent[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify({ actor, items: recents }))
  } catch {
    // Storage is off. The palette just has no recent documents next time.
  }
}

/** Forget the recent documents: the sign-in ran out, or someone else signed in. */
export function clearRecents(): void {
  try {
    window.localStorage.removeItem(RECENT_KEY)
  } catch {
    // Storage is off, so there is nothing kept.
  }
}
