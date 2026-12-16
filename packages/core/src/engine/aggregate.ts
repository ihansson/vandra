/**
 * Aggregate queries (spec section 05, "Aggregates"): counts, sums, averages,
 * minimums and maximums over the matching documents of one type, by group or
 * over the whole set. The check, the computation over documents for stores
 * that cannot group, and the order and paging of the groups.
 *
 * A key or a measure reads a value only when it has the field's own JSON
 * type. Anything else, a missing value included, is `null` as a key and is
 * left out of a measure. SQL stores apply the same rule, so they agree.
 */
import type { StoredDocument } from '../document.js'
import type { Path } from '../errors.js'
import {
  AGGREGATE_DEFAULT_LIMIT,
  AGGREGATE_MEASURES,
  type AggregateForm,
  type AggregateMeasure,
  type AggregateRow,
  DATE_PARTS,
  type DatePart,
  type GroupByForm,
  type GroupValue,
  type OrderByForm,
} from '../query/form.js'
import type { AnyField } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { bad, fromBase64Url, isObj, type Obj, own, toBase64Url, typeOf } from './util.js'

/** The JSON type a key reads, and for a date part, how many characters of the stored string. */
type KeyKind = 'string' | 'number' | 'boolean' | 'reference'

/** How many leading characters of a stored date or UTC datetime each part is. */
export const DATE_PART_LENGTH: Readonly<Record<DatePart, number>> = Object.freeze({
  year: 4,
  month: 7,
  day: 10,
})

const KEY_KINDS: Readonly<Record<string, KeyKind>> = {
  string: 'string',
  enum: 'string',
  date: 'string',
  datetime: 'string',
  number: 'number',
  boolean: 'boolean',
  reference: 'reference',
}
const DATE_KINDS = new Set(['date', 'datetime'])
/** System fields that can be grouped by. Both are UTC datetimes. */
const SYSTEM_KEYS = new Set(['_createdAt', '_updatedAt'])

const AGGREGATE_KEYS = new Set(['groupBy', ...AGGREGATE_MEASURES])

export interface GroupKey {
  field: string
  kind: KeyKind
  by?: DatePart
}

export interface AggregatePlan {
  /** The aggregate as checked, with every `groupBy` entry an object. */
  form: AggregateForm
  keys: readonly GroupKey[]
  measures: ReadonlyArray<{ measure: AggregateMeasure; field: string }>
  /** The order of the groups as given, with directions filled in. */
  order: OrderByForm[]
  limit: number
  /** Where the page starts, from `offset` or the cursor. */
  start: number
  /** The groups and figures over these documents, ordered and cut to the page. */
  run(docs: readonly StoredDocument[]): { items: AggregateRow[]; cursor?: string }
}

/** The key a document falls under for one entry of `groupBy`. */
export function groupValue(key: GroupKey, doc: StoredDocument): GroupValue {
  const value = (doc as Obj)[key.field]
  switch (key.kind) {
    case 'string': {
      if (typeof value !== 'string') return null
      if (!key.by) return value
      const length = DATE_PART_LENGTH[key.by]
      return value.length >= length ? value.slice(0, length) : null
    }
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    case 'boolean':
      return typeof value === 'boolean' ? value : null
    case 'reference':
      return isObj(value) && typeof value._ref === 'string' ? value._ref : null
  }
}

/** The opaque cursor of an aggregate page: where the next page starts, and for which order. */
export function aggregateCursor(signature: string, start: number): string {
  return toBase64Url(JSON.stringify({ a: signature, n: start }))
}

/**
 * What a cursor of an aggregate query is tied to: its groups and its order.
 * The SQL stores write the same, so a cursor from either side works on both.
 */
export function aggregateSignature(groupBy: readonly GroupByForm[], order: readonly OrderByForm[]): string {
  return JSON.stringify({ g: groupBy, o: order })
}

/** Nulls last in both directions, then strings by code unit, numbers and booleans as such. */
function compareValues(a: GroupValue | undefined, b: GroupValue | undefined, descending: boolean): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  const order = a < b ? -1 : a > b ? 1 : 0
  return descending ? -order : order
}

function names(list: unknown, what: string, path: Path): string[] {
  if (!Array.isArray(list) || list.length === 0) bad(`"${what}" must be a list of field names.`, path)
  const seen = new Set<string>()
  for (const [at, name] of list.entries()) {
    if (typeof name !== 'string') bad(`"${what}" must be a list of field names.`, [...path, String(at)])
    if (seen.has(name)) bad(`"${name}" is listed twice.`, [...path, String(at)])
    seen.add(name)
  }
  return list as string[]
}

/** Check the `aggregate`, `orderBy` and paging of an aggregate query on `type`. */
export function compileAggregate(
  schema: AnySchema,
  type: string,
  input: {
    aggregate: unknown
    orderBy: unknown
    limit: number | undefined
    offset: number | undefined
    cursor: unknown
  },
): AggregatePlan {
  const path: Path = ['aggregate']
  const form = input.aggregate
  if (!isObj(form)) bad('"aggregate" must be an object.', path)
  for (const key of Object.keys(form))
    if (!AGGREGATE_KEYS.has(key)) bad(`"${key}" is not part of an aggregate.`, [...path, key])
  const fields: Record<string, AnyField> = typeOf(schema, type)?.fields ?? {}

  const keys: GroupKey[] = []
  const groupBy: GroupByForm[] = []
  if (form.groupBy !== undefined) {
    if (!Array.isArray(form.groupBy) || form.groupBy.length === 0)
      bad('"groupBy" must be a list of fields, each a name or { field, by }.', [...path, 'groupBy'])
    for (const [index, entry] of form.groupBy.entries()) {
      const at = [...path, 'groupBy', String(index)]
      const item: Obj = typeof entry === 'string' ? { field: entry } : isObj(entry) ? entry : {}
      if (typeof item.field !== 'string') bad('Each entry is a field name or { field, by }.', at)
      for (const key of Object.keys(item))
        if (key !== 'field' && key !== 'by') bad(`"${key}" is not a grouping option.`, [...at, key])
      const name = item.field as string
      if (keys.some((key) => key.field === name)) bad(`"${name}" is grouped by twice.`, at)
      let kind: KeyKind
      let date: boolean
      if (SYSTEM_KEYS.has(name)) {
        kind = 'string'
        date = true
      } else {
        const field = own<AnyField>(fields, name)
        if (!field) bad(`"${name}" is not a field of "${type}" that can be grouped by.`, [...at, 'field'])
        const found = KEY_KINDS[field.def.kind]
        if (!found)
          bad(
            `"${name}" is a ${field.def.kind} field. Group by a string, number, boolean, date, datetime, enum or single reference field.`,
            [...at, 'field'],
          )
        if (field.def.localized)
          bad(`"${name}" is localised, and an aggregate cannot group by a localised field.`, [...at, 'field'])
        kind = found
        date = DATE_KINDS.has(field.def.kind)
      }
      const key: GroupKey = { field: name, kind }
      const normal: GroupByForm = { field: name }
      if (item.by !== undefined) {
        if (!(DATE_PARTS as readonly unknown[]).includes(item.by))
          bad(`"by" must be one of: ${DATE_PARTS.join(', ')}.`, [...at, 'by'])
        if (!date)
          bad(`"${name}" is not a date or datetime, so it cannot be grouped by ${item.by}.`, [...at, 'by'])
        key.by = item.by as DatePart
        normal.by = key.by
      }
      keys.push(key)
      groupBy.push(normal)
    }
  }

  const measures: Array<{ measure: AggregateMeasure; field: string }> = []
  const checked: AggregateForm = groupBy.length > 0 ? { groupBy } : {}
  for (const measure of AGGREGATE_MEASURES) {
    if (form[measure] === undefined) continue
    const list = names(form[measure], measure, [...path, measure])
    for (const [index, name] of list.entries()) {
      const at = [...path, measure, String(index)]
      const field = own<AnyField>(fields, name)
      if (!field) bad(`"${name}" is not a field of "${type}".`, at)
      if (field.def.kind !== 'number')
        bad(`"${name}" is a ${field.def.kind} field. "${measure}" takes number fields.`, at)
      if (field.def.localized)
        bad(`"${name}" is localised, and an aggregate cannot read a localised field.`, at)
      measures.push({ measure, field: name })
    }
    checked[measure] = [...list]
  }

  // The order of the groups: paths into the row.
  const orderPath: Path = ['orderBy']
  if (input.orderBy !== undefined && !Array.isArray(input.orderBy))
    bad('"orderBy" must be a list of { field, direction }.', orderPath)
  const order: OrderByForm[] = []
  const readers: Array<(row: AggregateRow) => GroupValue | undefined> = []
  for (const [index, entry] of ((input.orderBy as unknown[] | undefined) ?? []).entries()) {
    const at = [...orderPath, String(index)]
    if (!isObj(entry) || typeof entry.field !== 'string') bad('Each order needs a "field".', at)
    for (const key of Object.keys(entry))
      if (key !== 'field' && key !== 'direction') bad(`"${key}" is not an order option.`, [...at, key])
    const direction = entry.direction ?? 'asc'
    if (direction !== 'asc' && direction !== 'desc')
      bad('"direction" must be "asc" or "desc".', [...at, 'direction'])
    const target = entry.field
    const dot = target.indexOf('.')
    const head = dot < 0 ? target : target.slice(0, dot)
    const tail = dot < 0 ? '' : target.slice(dot + 1)
    if (target === 'count') readers.push((row) => row.count)
    else if (head === 'group' && keys.some((key) => key.field === tail))
      readers.push((row) => row.group[tail])
    else if (
      (AGGREGATE_MEASURES as readonly string[]).includes(head) &&
      measures.some((m) => m.measure === head && m.field === tail)
    )
      readers.push((row) => (row[head as AggregateMeasure] as Record<string, number | null>)[tail])
    else
      bad(
        `An aggregate is ordered by "count", "group.<field>" for a grouped field, or a measure it asks for such as "sum.<field>". "${target}" is none of these.`,
        [...at, 'field'],
      )
    order.push({ field: target, direction })
  }

  const signature = aggregateSignature(groupBy, order)
  const limit = input.limit ?? AGGREGATE_DEFAULT_LIMIT
  let start = input.offset ?? 0
  if (input.cursor !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fromBase64Url(String(input.cursor)))
    } catch {
      bad('The cursor is not one this server issued.', ['cursor'])
    }
    if (!isObj(parsed) || typeof parsed.n !== 'number' || !Number.isInteger(parsed.n) || parsed.n < 0)
      bad('The cursor is not one this server issued.', ['cursor'])
    if (parsed.a !== signature)
      bad(
        'The cursor belongs to an aggregate with other groups or another order. Use it with the same query.',
        ['cursor'],
      )
    start = parsed.n
  }

  const compare = (a: AggregateRow, b: AggregateRow): number => {
    for (const [index, read] of readers.entries()) {
      const result = compareValues(read(a), read(b), order[index]!.direction === 'desc')
      if (result !== 0) return result
    }
    for (const key of keys) {
      const result = compareValues(a.group[key.field], b.group[key.field], false)
      if (result !== 0) return result
    }
    return 0
  }

  return {
    form: checked,
    keys,
    measures,
    order,
    limit,
    start,
    run(docs) {
      const rows = new Map<string, { row: AggregateRow; sums: Map<string, [number, number]> }>()
      for (const doc of docs) {
        const values = keys.map((key) => groupValue(key, doc))
        const id = JSON.stringify(values)
        let entry = rows.get(id)
        if (!entry) {
          const group: Record<string, GroupValue> = {}
          for (const [index, key] of keys.entries()) group[key.field] = values[index]!
          entry = { row: { group, count: 0 }, sums: new Map() }
          rows.set(id, entry)
        }
        entry.row.count++
        for (const { measure, field } of measures) {
          const value = (doc as Obj)[field]
          if (typeof value !== 'number' || !Number.isFinite(value)) continue
          const at = `${measure}.${field}`
          const [sum, n] = entry.sums.get(at) ?? [0, 0]
          const best =
            measure === 'min' ? Math.min(sum, value) : measure === 'max' ? Math.max(sum, value) : sum + value
          entry.sums.set(at, [n === 0 ? value : best, n + 1])
        }
      }
      // Over no documents at all there is still one row when nothing is grouped.
      if (keys.length === 0 && rows.size === 0)
        rows.set('[]', { row: { group: {}, count: 0 }, sums: new Map() })
      const all = [...rows.values()].map(({ row, sums }) => {
        for (const { measure, field } of measures) {
          const [value, n] = sums.get(`${measure}.${field}`) ?? [0, 0]
          row[measure] ??= {}
          const out = row[measure] as Record<string, number | null>
          out[field] = measure === 'sum' ? value : n === 0 ? null : measure === 'avg' ? value / n : value
        }
        return row
      })
      all.sort(compare)
      const items = all.slice(start, start + limit)
      const next = start + limit
      return next < all.length ? { items, cursor: aggregateCursor(signature, next) } : { items }
    },
  }
}
