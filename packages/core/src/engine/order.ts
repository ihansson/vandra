/**
 * Ordering and cursors. Every order ends with `_id`, so paging is stable.
 * Strings compare by code unit, which is how they compare in every store.
 */
import type { StoredDocument } from '../document.js'
import type { Path } from '../errors.js'
import type { OrderByForm } from '../query/form.js'
import type { AnyField } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { collapse, type LocaleContext } from './locale.js'
import { bad, fromBase64Url, isObj, own, toBase64Url, typeOf } from './util.js'

const SORTABLE_KINDS = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])
const SORTABLE_SYSTEM = new Set(['_id', '_createdAt', '_updatedAt'])

type SortValue = string | number | boolean | undefined

export interface CompiledOrder {
  readonly form: OrderByForm[]
  compare(a: StoredDocument, b: StoredDocument): number
  /** An opaque cursor that resumes after `doc`. */
  cursorAfter(doc: StoredDocument): string
  /** A predicate keeping only documents that sort after the cursor. */
  after(cursor: string, path: Path): (doc: StoredDocument) => boolean
}

const RANK: Record<string, number> = { boolean: 0, number: 1, string: 2 }

/** Missing values sort last in both directions. */
function compareValues(a: SortValue, b: SortValue, descending: boolean): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  const order =
    typeof a === typeof b ? (a < b ? -1 : 1) : (RANK[typeof a] ?? 3) < (RANK[typeof b] ?? 3) ? -1 : 1
  return descending ? -order : order
}

export function compileOrder(
  schema: AnySchema,
  typeNames: readonly string[],
  form: unknown,
  opts: { locale?: LocaleContext | undefined; path?: Path } = {},
): CompiledOrder {
  const path = opts.path ?? ['orderBy']
  if (form !== undefined && !Array.isArray(form))
    bad('"orderBy" must be a list of { field, direction }.', path)
  const entries: OrderByForm[] = []
  const localized: boolean[] = []
  for (const [index, entry] of ((form as unknown[] | undefined) ?? []).entries()) {
    const at = [...path, String(index)]
    if (!isObj(entry) || typeof entry.field !== 'string') bad('Each order needs a "field".', at)
    for (const key of Object.keys(entry))
      if (key !== 'field' && key !== 'direction') bad(`"${key}" is not an order option.`, [...at, key])
    const direction = entry.direction ?? 'asc'
    if (direction !== 'asc' && direction !== 'desc')
      bad('"direction" must be "asc" or "desc".', [...at, 'direction'])
    let isLocalized = false
    if (!SORTABLE_SYSTEM.has(entry.field)) {
      for (const name of typeNames) {
        const field = own<AnyField>(typeOf(schema, name)?.fields, entry.field)
        if (!field) bad(`"${entry.field}" is not a field of "${name}".`, [...at, 'field'])
        if (!SORTABLE_KINDS.has(field.def.kind))
          bad(`"${entry.field}" is a ${field.def.kind} field, which cannot be ordered by.`, [...at, 'field'])
        isLocalized ||= field.def.localized
      }
    }
    entries.push({ field: entry.field, direction })
    localized.push(isLocalized)
  }

  // A localised field orders by the value the query's locale returns, or by
  // the default locale's value when the query names no locale.
  const defaultLocale = schema.defaultLocale as string | undefined
  const sortValue = (doc: StoredDocument, index: number): SortValue => {
    let value = doc[entries[index]!.field]
    if (localized[index] && isObj(value))
      value = opts.locale
        ? collapse(value, opts.locale)
        : defaultLocale === undefined
          ? undefined
          : value[defaultLocale]
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? value
      : undefined
  }
  const keyOf = (doc: StoredDocument): SortValue[] => entries.map((_entry, index) => sortValue(doc, index))
  const compareKeys = (a: SortValue[], aId: string, b: SortValue[], bId: string): number => {
    for (const [index, entry] of entries.entries()) {
      const order = compareValues(a[index], b[index], entry.direction === 'desc')
      if (order !== 0) return order
    }
    return aId < bId ? -1 : aId > bId ? 1 : 0
  }
  const signature = JSON.stringify(entries)

  return {
    form: entries,
    compare: (a, b) => compareKeys(keyOf(a), a._id, keyOf(b), b._id),
    cursorAfter(doc) {
      const key = keyOf(doc).map((value) => (value === undefined ? null : value))
      return toBase64Url(JSON.stringify({ o: signature, k: key, i: doc._id }))
    },
    after(cursor, at) {
      let parsed: unknown
      try {
        parsed = JSON.parse(fromBase64Url(cursor))
      } catch {
        bad('The cursor is not one this server issued.', at)
      }
      if (!isObj(parsed) || !Array.isArray(parsed.k) || typeof parsed.i !== 'string')
        bad('The cursor is not one this server issued.', at)
      if (parsed.o !== signature)
        bad('The cursor belongs to a query with a different order. Use it with the same "orderBy".', at)
      const key = (parsed.k as unknown[]).map((value) => (value === null ? undefined : (value as SortValue)))
      const id = parsed.i
      return (doc) => compareKeys(keyOf(doc), doc._id, key, id) > 0
    },
  }
}
