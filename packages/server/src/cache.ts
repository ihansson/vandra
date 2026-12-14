/**
 * Cache headers for read routes (spec section 05, "Caching and freshness"):
 * `Vandra-Cache-Tags`, `ETag` and `Cache-Control`.
 */
import { type AnyField, type AnySchema, ASSET_TYPE, type Query, type SelectForm } from '@vandra/core'

export const CACHE_TAGS_HEADER = 'Vandra-Cache-Tags'

type Fields = Record<string, AnyField>

function fieldsOf(schema: AnySchema, type: string): Fields {
  return ((schema.types as Record<string, { fields?: Fields }>)[type]?.fields ?? {}) as Fields
}

/**
 * The types a selection reads beyond the queried ones: the targets of every
 * reference it follows, the asset type for asset fields it returns, and the
 * types `$referencedBy` looks in. A selection that does not follow a reference
 * returns only `_ref` and reads nothing more.
 */
function collectSelectTypes(
  schema: AnySchema,
  fields: Fields,
  select: SelectForm | undefined,
  out: Set<string>,
  depth: number,
): void {
  if (depth > 16) return
  // No selection, or '*', returns every field at this level as stored.
  const all = !select || select['*'] === true
  for (const [name, field] of Object.entries(fields)) {
    const sub = select?.[name]
    if (!all && sub === undefined) continue
    collectFieldTypes(schema, field, typeof sub === 'object' ? (sub as SelectForm) : undefined, out, depth)
  }
  for (const value of Object.values(select ?? {})) {
    if (typeof value === 'object' && value !== null && '$referencedBy' in value) {
      const by = (value as { $referencedBy: { type: string; select?: SelectForm } }).$referencedBy
      out.add(by.type)
      collectSelectTypes(schema, fieldsOf(schema, by.type), by.select, out, depth + 1)
    }
  }
}

function collectFieldTypes(
  schema: AnySchema,
  field: AnyField,
  select: SelectForm | undefined,
  out: Set<string>,
  depth: number,
): void {
  const def = field.def
  switch (def.kind) {
    case 'reference':
      if (!select) return
      for (const target of def.to ?? []) {
        out.add(target)
        // A reference to several types keys its selection by type name.
        const own = (def.to?.length ?? 0) > 1 ? select[target] : select
        collectSelectTypes(
          schema,
          fieldsOf(schema, target),
          typeof own === 'object' ? (own as SelectForm) : undefined,
          out,
          depth + 1,
        )
      }
      return
    case 'asset':
      out.add(ASSET_TYPE)
      return
    case 'object':
      collectSelectTypes(schema, (def.fields ?? {}) as Fields, select, out, depth + 1)
      return
    case 'array':
      if (def.of) collectFieldTypes(schema, def.of, select, out, depth + 1)
      return
    case 'union':
      for (const [tag, member] of Object.entries(def.members ?? {})) {
        const own = select?.[tag]
        collectFieldTypes(
          schema,
          member,
          typeof own === 'object' ? (own as SelectForm) : undefined,
          out,
          depth + 1,
        )
      }
      return
    case 'richText':
      for (const [tag, member] of Object.entries({ ...(def.blocks ?? {}), ...(def.annotations ?? {}) })) {
        const own = select?.[tag]
        collectFieldTypes(
          schema,
          member,
          typeof own === 'object' ? (own as SelectForm) : undefined,
          out,
          depth + 1,
        )
      }
      return
    default:
      return
  }
}

/** Every document in a result: objects with a string `_id`. */
function collectDocuments(value: unknown, ids: Set<string>, types: Set<string>, depth = 0): void {
  if (depth > 64 || typeof value !== 'object' || value === null) return
  if (Array.isArray(value)) {
    for (const item of value) collectDocuments(item, ids, types, depth + 1)
    return
  }
  const record = value as Record<string, unknown>
  if (typeof record._id === 'string') {
    ids.add(record._id)
    if (typeof record._type === 'string') types.add(record._type)
  }
  for (const item of Object.values(record)) collectDocuments(item, ids, types, depth + 1)
}

/**
 * The cache tags of a read: `type:<name>` for every type it read, including
 * those reached through references, and `id:<id>` for every document it
 * returned. `ids` adds documents asked for by id, so that a lookup that found
 * nothing is still purged when the document is published.
 */
export function cacheTags(
  schema: AnySchema,
  read: { query?: Query; result: unknown; ids?: readonly string[] },
): string[] {
  const types = new Set<string>()
  const ids = new Set<string>(read.ids ?? [])
  if (read.query) {
    const from = Array.isArray(read.query.from) ? read.query.from : [read.query.from]
    const multi = from.length > 1
    for (const type of from) {
      types.add(type)
      // Several types key the selection by type name. Over-reading is safe:
      // a tag too many purges a response early, a tag too few leaves it stale.
      const select = multi ? read.query.select?.[type] : read.query.select
      collectSelectTypes(
        schema,
        fieldsOf(schema, type),
        typeof select === 'object' ? (select as SelectForm) : undefined,
        types,
        0,
      )
    }
  }
  collectDocuments(read.result, ids, types)
  return [...[...types].sort().map((type) => `type:${type}`), ...[...ids].sort().map((id) => `id:${id}`)]
}

/**
 * Header values are limited in practice (CDNs cut them at 8 to 16 KB). A
 * list that would be longer keeps every type tag, which is what purges a list
 * on publish, and drops id tags from the end.
 */
export function cacheTagsHeader(tags: readonly string[], limit = 8 * 1024): string {
  let header = ''
  for (const tag of tags) {
    const next = header ? `${header}, ${tag}` : tag
    if (next.length > limit && tag.startsWith('id:')) break
    header = next
  }
  return header
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function digest(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return base64url(hash.subarray(0, 18))
}

/** An entity tag from the response body. */
export async function bodyTag(body: string): Promise<string> {
  return `W/"${await digest(body)}"`
}

/**
 * An entity tag from the store's version token, the request and the actor,
 * so a matching `If-None-Match` is answered without running the read.
 */
export async function versionTag(version: string, request: string, actor: string): Promise<string> {
  return `W/"v.${await digest(`${version}\n${actor}\n${request}`)}"`
}

/** Whether `If-None-Match` names this tag. Weak comparison, as for `GET`. */
export function matches(ifNoneMatch: string | null, tag: string): boolean {
  if (!ifNoneMatch) return false
  if (ifNoneMatch.trim() === '*') return true
  const bare = tag.replace(/^W\//, '')
  return ifNoneMatch.split(',').some((candidate) => candidate.trim().replace(/^W\//, '') === bare)
}
