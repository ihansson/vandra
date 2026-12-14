/**
 * The four primitives of the data model (spec section 03): documents,
 * references, assets and actors. Everything here is part of the document
 * format, which is the strongest stability promise Vandra makes.
 */

/** Which copy of a document is meant. Both copies share one `_id`. */
export type Perspective = 'published' | 'draft'

declare const REF_TARGET: unique symbol

/**
 * A typed pointer to another document. Stored as `{ "_ref": "<id>" }`.
 * The target type names exist only in the type system.
 */
export interface Ref<T extends string = string> {
  _ref: string
  readonly [REF_TARGET]?: T
}

export interface Crop {
  top: number
  bottom: number
  left: number
  right: number
}

export interface Hotspot {
  x: number
  y: number
}

/** An asset field as stored: a reference plus the details of this one use. */
export interface AssetRef {
  _ref: string
  alt?: string
  crop?: Crop
  hotspot?: Hotspot
}

/** An asset field as returned by queries, unless `.raw()` is used. */
export interface ResolvedAssetBase {
  _ref: string
  url: string
  mimeType: string
  width?: number
  height?: number
  lqip?: string
  alt?: string
  crop?: Crop
  hotspot?: Hotspot
}

/** The reserved document type for assets. */
export const ASSET_TYPE = 'vandra.asset'
export type AssetTypeName = typeof ASSET_TYPE

/** Names reserved on every asset field value. */
export const ASSET_USE_RESERVED = ['alt', 'crop', 'hotspot'] as const

/** System fields carried by every document. */
export interface SystemFields<N extends string = string> {
  _id: string
  _type: N
  _rev: string
  _createdAt: string
  _updatedAt: string
  _updatedBy: string
}

/** System fields added to documents of a document-localised type. */
export interface LocaleSystemFields<L extends string = string> {
  _locale: L
  _translationKey: string
}

/**
 * A document as a store holds it. Stores never interpret user fields.
 * `_baseRev` exists only on a draft copy that was started from a published one.
 */
export interface StoredDocument extends SystemFields {
  _baseRev?: string
  _locale?: string
  _translationKey?: string
  [field: string]: unknown
}

/** Fields added to draft-perspective query results (spec section 05). */
export interface DraftStatusFields {
  _status?: 'draft' | 'published'
  _incomplete?: true
}

/** Whoever performed an operation. Supplied by auth plugins, recorded on writes. */
export interface Actor {
  /** Stable and namespaced by the plugin that issued it, for example `github:1234`. */
  id: string
  kind: 'person' | 'agent' | 'system'
  name?: string
  /** Roles, scopes and anything else the access policy reads. */
  claims: Record<string, unknown>
}

/** What `resolveActors` returns so history can show names instead of ids. */
export interface ActorProfile {
  id: string
  name?: string
  avatarUrl?: string
}

export const SYSTEM_ACTOR: Actor = Object.freeze({
  id: 'system',
  kind: 'system',
  claims: Object.freeze({}),
}) as Actor

// ---------------------------------------------------------------------------
// Ids, keys and names
// ---------------------------------------------------------------------------

export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,127}$/

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value)
}

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz'

function randomChars(length: number): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const byte of bytes) out += CROCKFORD[byte & 31]
  return out
}

/** A lowercase ULID: 26 characters that sort by creation time. */
export function generateId(now: number = Date.now()): string {
  let time = ''
  let rest = Math.floor(now)
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[rest % 32] + time
    rest = Math.floor(rest / 32)
  }
  return time + randomChars(16)
}

/** A `_key` for an object inside an array. Unique within that array is enough. */
export function generateKey(taken?: Iterable<string>): string {
  const used = new Set(taken)
  let key = randomChars(8)
  while (used.has(key)) key = randomChars(8)
  return key
}

/** Type names: dot-separated segments of letters and digits, each starting with a letter. */
export const TYPE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)*$/
/** Field names and union tags. A leading `_` belongs to core and a leading `$` to the query form. */
export const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/
/** Locale codes in BCP 47 style: `en`, `pt-BR`, `zh-Hant`. */
export const LOCALE_PATTERN = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/

/**
 * The fixed id of a singleton document. The spec gives this as the type name,
 * or the type name and locale for a localised singleton. Ids are lowercase and
 * have no dots, so the name is lowercased and dots become hyphens.
 */
export function singletonId(typeName: string, locale?: string): string {
  const base = typeName.toLowerCase().replaceAll('.', '-')
  return locale ? `${base}-${locale.toLowerCase()}` : base
}

/** The id tried first for a new translation: `hello-world-de`. */
export function translationId(sourceId: string, locale: string): string {
  return `${sourceId}-${locale.toLowerCase()}`
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Normalise any date input to the one stored form: `YYYY-MM-DDTHH:mm:ss.sssZ`. */
export function toDatetime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new RangeError(`Not a valid datetime: ${String(value)}`)
  return date.toISOString()
}

export function isDatetime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false
  const time = Date.parse(value)
  return !Number.isNaN(time) && new Date(time).toISOString() === value
}

/** A calendar date, `YYYY-MM-DD`, with no time zone. */
export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
}

// ---------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------

/** Deterministic JSON with sorted keys. Used for revisions, cache keys and file output. */
export function stableStringify(value: unknown, indent?: number): string {
  return JSON.stringify(sortKeys(value), null, indent)
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as object).sort()) {
      const item = (value as Record<string, unknown>)[key]
      if (item !== undefined) out[key] = sortKeys(item)
    }
    return out
  }
  return value
}

/**
 * A revision derived from content, for stores that prefer not to store one.
 * `_rev` itself is left out of the hash. Returns 16 hex characters.
 */
export function contentRev(doc: Record<string, unknown>): string {
  const { _rev: _ignored, ...rest } = doc
  const text = stableStringify(rest)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) ^ (h1 >>> 13)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}
