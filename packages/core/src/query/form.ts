/**
 * The JSON query form (spec section 05). This is the protocol: the typed
 * builder compiles to it, HTTP and MCP accept it, and stores receive it.
 * It carries its own version so it can evolve independently of packages.
 */
import type { Perspective } from '../document.js'

export const QUERY_FORM_VERSION = 1

export type WhereScalar = string | number | boolean

/**
 * Operators on one field. A bare value is shorthand for `eq`.
 *
 * - `contains` is a substring match on strings and a membership test on arrays.
 * - `exists: false` matches documents where the field is absent.
 */
export interface WhereOperators {
  eq?: WhereScalar
  ne?: WhereScalar
  in?: WhereScalar[]
  nin?: WhereScalar[]
  lt?: string | number
  lte?: string | number
  gt?: string | number
  gte?: string | number
  contains?: WhereScalar
  startsWith?: string
  exists?: boolean
}

export const WHERE_OPERATORS = [
  'eq',
  'ne',
  'in',
  'nin',
  'lt',
  'lte',
  'gt',
  'gte',
  'contains',
  'startsWith',
  'exists',
] as const
export type WhereOperator = (typeof WHERE_OPERATORS)[number]

/**
 * A filter. Keys are field names, system fields (`_id`, `_type`, ...) or the
 * combinators `$and`, `$or` and `$not`.
 *
 * What an object value means depends on the field's kind in the schema:
 * - scalar or array field: operators
 * - object field: a nested filter on its fields
 * - reference field: a nested filter on the target document, one level deep.
 *   A bare string is shorthand for `{ _id: <string> }`.
 */
export interface WhereForm {
  $and?: WhereForm[]
  $or?: WhereForm[]
  $not?: WhereForm
  [field: string]: WhereScalar | WhereOperators | WhereForm | WhereForm[] | undefined
}

export interface OrderByForm {
  field: string
  direction?: 'asc' | 'desc'
}

/** The `$referencedBy` entry of a selection: documents of `type` whose `field` points here. */
export interface ReferencedByForm {
  type: string
  field: string
  where?: WhereForm
  select?: SelectForm
  orderBy?: OrderByForm[]
  /** Defaults to 20. */
  limit?: number
  /** Return the number of referring documents instead of the documents. */
  count?: boolean
}

export const REFERENCED_BY_DEFAULT_LIMIT = 20

/**
 * A selection. `'*': true` selects every field at that level. Inside a union,
 * a rich text field or a reference to several types, keys are tags or type
 * names. Any other key holding `{ $referencedBy }` is a reverse lookup under a
 * name the caller chose.
 */
export interface SelectForm {
  [key: string]: true | SelectForm | { $referencedBy: ReferencedByForm }
}

export interface LocaleForm {
  code: string
  /**
   * Locales tried, in order, before the default locale. `false` turns
   * fallback off entirely, including the final step to the default locale.
   */
  fallback?: string[] | false
  /** Lists only: add fallback versions of documents with no version in `code`. */
  includeFallback?: boolean
}

/** A part of a date to group by. Datetimes are cut in UTC, as they are stored. */
export type DatePart = 'year' | 'month' | 'day'

export const DATE_PARTS = ['year', 'month', 'day'] as const

/**
 * One key to group by. A field name, or `{ field, by }` to group a date or
 * datetime field by its year (`2026`), month (`2026-03`) or day (`2026-03-14`).
 */
export type GroupByEntry = string | GroupByForm

export interface GroupByForm {
  field: string
  by?: DatePart
}

/**
 * Counts and figures over the matching documents of one type, by group or
 * over the whole set (spec section 05, "Aggregates"). Every row carries
 * `count`. The other keys list number fields.
 */
export interface AggregateForm {
  /** Top-level scalar fields, single references, `_createdAt` or `_updatedAt`. Omit for one row over everything. */
  groupBy?: GroupByEntry[]
  sum?: string[]
  avg?: string[]
  min?: string[]
  max?: string[]
}

export const AGGREGATE_MEASURES = ['sum', 'avg', 'min', 'max'] as const
export type AggregateMeasure = (typeof AGGREGATE_MEASURES)[number]

/** How many groups one page holds when the query gives no `limit`. */
export const AGGREGATE_DEFAULT_LIMIT = 1000

/** A group key: a scalar, a reference's id, a date part, or `null` where the field has no value of its kind. */
export type GroupValue = string | number | boolean | null

/**
 * One row of an aggregate query. `group` holds one key per `groupBy` entry,
 * named by its field. `sum` is 0 over no values, and `avg`, `min` and `max`
 * are `null`.
 */
export interface AggregateRow {
  group: Record<string, GroupValue>
  count: number
  sum?: Record<string, number>
  avg?: Record<string, number | null>
  min?: Record<string, number | null>
  max?: Record<string, number | null>
}

export interface Query {
  from: string | string[]
  where?: WhereForm
  select?: SelectForm
  orderBy?: OrderByForm[]
  limit?: number
  offset?: number
  /** An opaque cursor from a previous response. Excludes `offset`. */
  cursor?: string
  locale?: LocaleForm
  /** Defaults to `published`. */
  perspective?: Perspective
  /** Full text search. Only when the store declares it. */
  search?: string
  /** Also return the total number of matches, ignoring paging. */
  count?: boolean
  /** Return asset fields as stored instead of resolved. */
  raw?: boolean
  /**
   * `markdown` returns each selected rich text field as a Markdown string,
   * as stored, without expanding the references inside it. The typed builder
   * does not set it, so its row types always describe Portable Text.
   */
  richText?: 'markdown'
  /**
   * End each string an editor wrote with an invisible marker naming the
   * document and field it came from, for a preview page that lets an
   * editor click through to the Studio (spec section 09). For previews
   * only: a marked string no longer equals the stored one.
   */
  stega?: boolean
  /**
   * Return counts and figures by group instead of documents: `items` are
   * `AggregateRow`s. One type only, and no `select`, `search`, `count`,
   * `raw`, `richText` or `stega`. `orderBy` then names `count`, a grouped
   * field, or a measure such as `sum.words`, and `limit` counts groups.
   */
  aggregate?: AggregateForm
}

/** What a query returns on every surface. */
export interface QueryResponse<Row = unknown> {
  items: Row[]
  /** Present when the query asked for `count`. */
  count?: number
  /** Present when there are more results. */
  cursor?: string
}

/** Reference traversal depth allowed in one query unless configured otherwise. */
export const DEFAULT_SELECT_DEPTH = 5

export function isReferencedBySelection(value: unknown): value is { $referencedBy: ReferencedByForm } {
  return typeof value === 'object' && value !== null && '$referencedBy' in value
}
