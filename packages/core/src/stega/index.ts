/**
 * Source markers (spec section 09, "Seeing where content comes from"). In a
 * query with `stega: true`, each string an editor wrote ends with an
 * invisible marker that names the document and the field it came from. A
 * preview page finds the markers in its own text and lets an editor click
 * through to that field in the Studio.
 *
 * A marker is written in Unicode tag characters (U+E0000 to U+E007F), which
 * are default-ignorable: browsers draw nothing for them and they take no
 * space. It is the payload, ASCII JSON, with each character moved into the
 * tag block, between U+E0001 and U+E007F:
 *
 *     {"v":1,"id":"home","type":"page","path":["title"]}
 *
 * Nothing in this file touches the DOM or the schema, so the preview script
 * can import it on its own (`@vandracms/core/stega`).
 */
import type { Path } from '../errors.js'

/** Where one string came from. */
export interface StegaSource {
  /** The document's `_id`. */
  id: string
  /** The document's `_type`. */
  type: string
  /** The field inside the document, as a patch path. */
  path: Path
}

const BEGIN = 0xe0001
const END = 0xe007f
const SHIFT = 0xe0000
const VERSION = 1

/** Every marker in a string, with its payload. */
const MARKER = /\u{E0001}([\u{E0020}-\u{E007E}]*)\u{E007F}/gu
const ANY_MARKER = /\u{E0001}[\u{E0020}-\u{E007E}]*\u{E007F}/u

/** JSON with everything outside printable ASCII written as `\u` escapes, so each character fits one tag. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** The invisible marker for a source. */
export function stegaMarker(source: StegaSource): string {
  const payload = asciiJson({ v: VERSION, id: source.id, type: source.type, path: source.path })
  let out = String.fromCodePoint(BEGIN)
  for (let i = 0; i < payload.length; i++) out += String.fromCodePoint(SHIFT + payload.charCodeAt(i))
  return out + String.fromCodePoint(END)
}

/** `text` with the marker for `source` after it. A string that already has one is left alone. */
export function stegaEncode(text: string, source: StegaSource): string {
  if (ANY_MARKER.test(text)) return text
  return text + stegaMarker(source)
}

function isPath(value: unknown): value is Path {
  return (
    Array.isArray(value) &&
    value.every(
      (segment) =>
        typeof segment === 'string' ||
        (typeof segment === 'object' &&
          segment !== null &&
          typeof (segment as { _key?: unknown })._key === 'string'),
    )
  )
}

function readPayload(tags: string): StegaSource | undefined {
  let json = ''
  for (const char of tags) json += String.fromCharCode(char.codePointAt(0)! - SHIFT)
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const { v, id, type, path } = value as Record<string, unknown>
  if (v !== VERSION || typeof id !== 'string' || typeof type !== 'string' || !isPath(path)) return undefined
  return { id, type, path }
}

/** The sources marked in a string, in order. Markers that cannot be read are skipped. */
export function stegaSources(text: string): StegaSource[] {
  const out: StegaSource[] = []
  for (const match of text.matchAll(MARKER)) {
    const source = readPayload(match[1]!)
    if (source) out.push(source)
  }
  return out
}

/** Whether a string holds a marker. Cheap enough to run on every text node of a page. */
export function hasStega(text: string): boolean {
  return ANY_MARKER.test(text)
}

/**
 * A value with every marker taken out of its strings, at any depth. Use it
 * where a string from a preview query is compared, used as a key or put in
 * a URL: `stegaClean(page.layout) === 'wide'`.
 */
export function stegaClean<T>(value: T): T {
  if (typeof value === 'string') return value.replace(MARKER, '') as T
  if (Array.isArray(value)) return value.map(stegaClean) as T
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = stegaClean(item)
    return out as T
  }
  return value
}
