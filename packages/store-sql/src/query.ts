/**
 * Turns a query in the JSON form into SQL, with the meaning core's own engine
 * gives it (`packages/core/src/engine`). Anything this cannot say exactly is
 * `Untranslatable`, and the store then answers `Unsupported`, so core runs
 * the query itself. A slower right answer always beats a fast wrong one.
 */
import {
  AGGREGATE_DEFAULT_LIMIT,
  AGGREGATE_MEASURES,
  type AggregateMeasure,
  type AggregateRow,
  type AnySchema,
  aggregateCursor,
  aggregateSignature,
  DATE_PART_LENGTH,
  type DatePart,
  type FieldDef,
  type GroupByForm,
  type GroupValue,
  type OrderByForm,
  type Query,
  type StoredDocument,
} from '@vandracms/core'
import type { Base, Dialect, Node, TableNames } from './dialect.js'
import { join, list, raw, type Sql, sql } from './sql.js'

export class Untranslatable extends Error {}

function no(why: string): never {
  throw new Untranslatable(why)
}

type Obj = Record<string, unknown>

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A condition on the row under `d`. `missing` is what it comes to when the
 * value it tests is absent, which decides a localised field with no value.
 * `constant` is set when the answer does not depend on the row.
 */
interface Cond {
  sql: Sql
  missing: boolean
  constant?: boolean
}

interface Context {
  d: Dialect
  schema: AnySchema | undefined
  /** The type the filter is being read for. */
  type: string
  /** The locales a localised field is read in, in order. Undefined when the query names no locale. */
  chain: readonly string[] | undefined
}

const constant = (d: Dialect, value: boolean, missing = value): Cond => ({
  sql: value ? d.TRUE : d.FALSE,
  missing,
  constant: value,
})

function all(d: Dialect, conds: readonly Cond[]): Cond {
  const missing = conds.every((cond) => cond.missing)
  if (conds.some((cond) => cond.constant === false)) return constant(d, false, missing)
  const rest = conds.filter((cond) => cond.constant !== true)
  if (rest.length === 0) return constant(d, true, missing)
  if (rest.length === 1) return { sql: rest[0]!.sql, missing }
  return {
    sql: sql`(${join(
      rest.map((cond) => cond.sql),
      ' AND ',
    )})`,
    missing,
  }
}

function any(d: Dialect, conds: readonly Cond[]): Cond {
  const missing = conds.some((cond) => cond.missing)
  if (conds.some((cond) => cond.constant === true)) return constant(d, true, missing)
  const rest = conds.filter((cond) => cond.constant !== false)
  if (rest.length === 0) return constant(d, false, missing)
  if (rest.length === 1) return { sql: rest[0]!.sql, missing }
  return {
    sql: sql`(${join(
      rest.map((cond) => cond.sql),
      ' OR ',
    )})`,
    missing,
  }
}

function not(d: Dialect, cond: Cond): Cond {
  if (cond.constant !== undefined) return constant(d, !cond.constant, !cond.missing)
  return { sql: sql`(NOT ${cond.sql})`, missing: !cond.missing }
}

/**
 * Combine parts that may each be untranslatable. A part that settles the
 * answer on its own wins over one that could not be read: a read rule for
 * another type sits behind `_type`, and names fields this type does not have.
 */
function lazily(d: Dialect, settles: boolean, parts: ReadonlyArray<() => Cond>): Cond {
  const conds: Cond[] = []
  let failure: unknown
  for (const part of parts) {
    try {
      conds.push(part())
    } catch (error) {
      if (!(error instanceof Untranslatable)) throw error
      failure ??= error
    }
  }
  if (failure !== undefined && !conds.some((cond) => cond.constant === settles)) throw failure
  return settles ? any(d, conds) : all(d, conds)
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

const BASES: Partial<Record<string, Base>> = {
  string: 'str',
  datetime: 'str',
  date: 'str',
  enum: 'str',
  number: 'num',
  boolean: 'bool',
}

/** The parameter for a filter value, refusing a value of the wrong type. */
function param(base: Base, value: unknown): string | number {
  if (base === 'str' && typeof value === 'string') return value
  if (base === 'num' && typeof value === 'number' && Number.isFinite(value)) return value
  if (base === 'bool' && typeof value === 'boolean') return value ? 1 : 0
  return no('a filter value of the wrong type')
}

const COMPARE: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=' }

/**
 * Operators on one scalar. `value` is the typed value or NULL, and `exists`
 * says whether there is a value at all.
 */
function operators(d: Dialect, ops: Obj, base: Base, value: Sql, exists: Sql): Cond {
  const conds: Cond[] = []
  for (const [op, wanted] of Object.entries(ops)) {
    if (wanted === undefined) continue
    switch (op) {
      case 'exists':
        if (typeof wanted !== 'boolean') no('exists')
        conds.push(wanted ? { sql: exists, missing: false } : { sql: sql`(NOT ${exists})`, missing: true })
        break
      case 'in':
      case 'nin': {
        if (!Array.isArray(wanted)) no(op)
        const values = (wanted as unknown[]).map((item) => param(base, item))
        const found: Cond =
          values.length === 0
            ? constant(d, false)
            : { sql: d.truthy(sql`${value} IN (${list(values)})`), missing: false }
        conds.push(op === 'in' ? found : not(d, found))
        break
      }
      case 'contains':
      case 'startsWith': {
        if (base !== 'str' || typeof wanted !== 'string') no(op)
        const text = wanted as string
        conds.push({
          sql:
            text === ''
              ? sql`(${value} IS NOT NULL)`
              : d.truthy(op === 'contains' ? d.contains(value, text) : d.startsWith(value, text)),
          missing: false,
        })
        break
      }
      case 'eq':
        conds.push({ sql: d.truthy(sql`${value} = ${param(base, wanted)}`), missing: false })
        break
      case 'ne':
        conds.push({ sql: sql`(NOT ${d.truthy(sql`${value} = ${param(base, wanted)}`)})`, missing: true })
        break
      case 'lt':
      case 'lte':
      case 'gt':
      case 'gte': {
        if (base === 'bool') no(op)
        const left = base === 'str' ? d.ordered(value) : value
        conds.push({
          sql: d.truthy(sql`${left} ${raw(COMPARE[op]!)} ${param(base, wanted)}`),
          missing: false,
        })
        break
      }
      default:
        no(`the operator ${op}`)
    }
  }
  return all(d, conds)
}

function scalar(d: Dialect, node: Node, base: Base, value: unknown, exists = d.exists(node)): Cond {
  return operators(d, isObj(value) ? value : { eq: value }, base, d.typed(node, base), exists)
}

/** A filter that may only ask whether the field is there. */
function existsOnly(d: Dialect, node: Node, value: unknown): Cond {
  if (!isObj(value)) no('a filter on a field that can only be tested with exists')
  for (const [key, item] of Object.entries(value)) if (key !== 'exists' && item !== undefined) no(key)
  return operators(d, value, 'str', raw('NULL'), d.exists(node))
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

type Fields = Record<string, { def: Readonly<FieldDef> }>

function plain(c: Context, def: Readonly<FieldDef>, value: unknown, path: readonly string[]): Cond {
  const { d } = c
  const node: Node = { path }
  const base = BASES[def.kind]
  if (base) return scalar(d, node, base, value)
  switch (def.kind) {
    case 'object':
      return group(c, (def.fields ?? {}) as Fields, value, path, false)
    case 'array': {
      if (!isObj(value)) no('a list filter')
      const { contains, ...rest } = value
      const there = existsOnly(d, node, rest)
      if (contains === undefined) return there
      const item = def.of?.def
      let has: Sql
      if (item?.kind === 'reference') {
        if (typeof contains !== 'string') no('contains')
        has = d.hasRef(node, contains as string)
      } else {
        const itemBase = item ? BASES[item.kind] : undefined
        if (!itemBase) no('contains on this kind of list')
        param(itemBase!, contains)
        has = d.hasItem(node, itemBase!, contains as string | number | boolean)
      }
      return all(d, [there, { sql: has, missing: false }])
    }
    case 'reference': {
      // A reference is stored as `{ _ref: id }`, and only a string there is an id.
      const id: Node = { path: [...path, '_ref'] }
      const idExists = sql`(${d.typed(id, 'str')} IS NOT NULL)`
      if (!isObj(value)) return scalar(d, id, 'str', value, idExists)
      const { _id, ...rest } = value
      // A filter on the target's own fields needs the target and its read rule. Core does that.
      if (Object.values(rest).some((item) => item !== undefined)) no('a filter through a reference')
      return _id === undefined ? constant(d, true) : scalar(d, id, 'str', _id, idExists)
    }
    default:
      return existsOnly(d, node, value)
  }
}

/**
 * A localised field holds one value per locale. With a locale the filter sees
 * the first value along the chain. Without one it matches when any locale's
 * value does.
 */
function field(c: Context, def: Readonly<FieldDef>, value: unknown, path: readonly string[]): Cond {
  if (!def.localized) return plain(c, def, value, path)
  const { d } = c
  const locales = c.chain ?? ((c.schema?.locales ?? []) as readonly string[])
  const parts = locales.map((code) => {
    const at = [...path, code]
    return { exists: d.exists({ path: at }), cond: plain(c, def, value, at) }
  })
  // The answer for a document with no value is the same wherever the value would have been.
  const missing = (parts[0]?.cond ?? plain(c, def, value, [...path, '-'])).missing
  const otherwise = missing ? d.TRUE : d.FALSE
  if (parts.length === 0) return constant(d, missing)
  if (c.chain) {
    const arms = parts.map((part) => sql`WHEN ${part.exists} THEN ${part.cond.sql}`)
    return { sql: sql`(CASE ${join(arms, ' ')} ELSE ${otherwise} END)`, missing }
  }
  const some = join(
    parts.map((part) => sql`(${part.exists} AND ${part.cond.sql})`),
    ' OR ',
  )
  const none = sql`NOT (${join(
    parts.map((part) => part.exists),
    ' OR ',
  )})`
  return { sql: missing ? sql`(${some} OR ${none})` : sql`(${some})`, missing }
}

const SYSTEM_COLUMNS: Record<string, Node> = {
  _id: { column: 'id' },
  _rev: { column: 'rev' },
  _createdAt: { column: 'created_at' },
  _updatedAt: { column: 'updated_at' },
  _locale: { column: 'locale' },
  _translationKey: { column: 'translation_key' },
  _updatedBy: { path: ['_updatedBy'] },
}

/** A filter on `_type`, which is known here, so it is worked out now. */
function typeTest(d: Dialect, type: string, value: unknown): Cond {
  const ops = isObj(value) ? value : { eq: value }
  let result = true
  for (const [op, wanted] of Object.entries(ops)) {
    if (wanted === undefined) continue
    if (op === 'eq') result &&= type === wanted
    else if (op === 'ne') result &&= type !== wanted
    else if (op === 'in' && Array.isArray(wanted)) result &&= wanted.includes(type)
    else if (op === 'nin' && Array.isArray(wanted)) result &&= !wanted.includes(type)
    else if (op === 'exists' && typeof wanted === 'boolean') result &&= wanted
    else no(`the operator ${op} on _type`)
  }
  return constant(d, result)
}

function group(c: Context, fields: Fields, form: unknown, path: readonly string[], top: boolean): Cond {
  if (!isObj(form)) no('a filter that is not an object')
  const { d } = c
  const parts: Array<() => Cond> = []
  for (const [key, value] of Object.entries(form)) {
    if (value === undefined) continue
    if (key === '$and' || key === '$or') {
      if (!top || !Array.isArray(value)) no(key)
      const inner = (value as unknown[]).map((item) => () => group(c, fields, item, path, true))
      parts.push(() => lazily(d, key === '$or', inner))
    } else if (key === '$not') {
      if (!top) no(key)
      parts.push(() => not(d, group(c, fields, value, path, true)))
    } else if (key.startsWith('$')) no(key)
    else if (top && key === '_type') parts.push(() => typeTest(d, c.type, value))
    else if (top && Object.hasOwn(SYSTEM_COLUMNS, key))
      parts.push(() => scalar(d, SYSTEM_COLUMNS[key]!, 'str', value))
    else
      parts.push(() => {
        const found = Object.hasOwn(fields, key) ? fields[key] : undefined
        if (!found) no(`the field ${key}, which this store knows nothing about`)
        return field(c, found!.def, value, [...path, key])
      })
  }
  return lazily(d, false, parts)
}

// ---------------------------------------------------------------------------
// Order and cursors
// ---------------------------------------------------------------------------

interface SortEntry {
  field: string
  direction: 'asc' | 'desc'
  rank: Sql
  num: Sql
  str: Sql
  /** The value core orders this document by, for the cursor. */
  valueOf(doc: StoredDocument): string | number | boolean | undefined
}

const SORT_COLUMNS: Record<string, string> = { _id: 'id', _createdAt: 'created_at', _updatedAt: 'updated_at' }

function fieldsOf(schema: AnySchema | undefined, type: string): Fields | undefined {
  const types = schema?.types as Record<string, { fields: Fields }> | undefined
  return types && Object.hasOwn(types, type) ? types[type]!.fields : undefined
}

function sortEntry(
  d: Dialect,
  schema: AnySchema | undefined,
  types: readonly string[],
  chain: readonly string[] | undefined,
  form: unknown,
): SortEntry {
  if (!isObj(form) || typeof form.field !== 'string') no('an order without a field')
  const name = form.field as string
  const direction = form.direction ?? 'asc'
  if (direction !== 'asc' && direction !== 'desc') no('an order direction')
  const scalarOf = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined
  const build = (node: Node, codes: readonly string[]) => {
    const along = (pick: (node: Node) => Sql): Sql => {
      if (codes.length === 0 || 'column' in node) return pick(node)
      const arms = codes.map((code) => {
        const at: Node = { path: [...node.path, code] }
        return sql`WHEN ${d.exists(at)} THEN ${pick(at)}`
      })
      return sql`(CASE ${join(arms, ' ')} ELSE ${pick(node)} END)`
    }
    return {
      rank: along((at) => d.rank(at)),
      num: along((at) => d.sortNum(at)),
      str: along((at) => d.sortStr(at)),
    }
  }
  if (Object.hasOwn(SORT_COLUMNS, name))
    return {
      field: name,
      direction,
      ...build({ column: SORT_COLUMNS[name]! }, []),
      valueOf: (doc) => scalarOf((doc as Obj)[name]),
    }
  if (name.startsWith('_')) no(`ordering by ${name}`)
  let localized = false
  for (const type of types) {
    const found = fieldsOf(schema, type)
    const def = found && Object.hasOwn(found, name) ? found[name]!.def : undefined
    if (!def) no(`ordering by ${name}, which this store knows nothing about`)
    localized ||= def!.localized
  }
  const defaultLocale = schema?.defaultLocale as string | undefined
  const codes = localized ? (chain ?? (defaultLocale === undefined ? [] : [defaultLocale])) : []
  return {
    field: name,
    direction,
    ...build({ path: [name] }, codes),
    valueOf(doc) {
      let value = (doc as Obj)[name]
      if (localized && isObj(value)) {
        const map = value
        value = undefined
        for (const code of codes)
          if (map[code] !== undefined) {
            value = map[code]
            break
          }
      }
      return scalarOf(value)
    },
  }
}

function toBase64Url(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}

/** Rows that sort after the cursor, in the order core defines: missing values last, then by id. */
function afterCursor(entries: readonly SortEntry[], signature: string, cursor: string): Sql {
  let parsed: unknown
  try {
    parsed = JSON.parse(fromBase64Url(cursor))
  } catch {
    no('a cursor this store did not issue')
  }
  if (!isObj(parsed) || !Array.isArray(parsed.k) || typeof parsed.i !== 'string' || parsed.o !== signature)
    no('a cursor for another order')
  const keys = (parsed as Obj).k as unknown[]
  if (keys.length !== entries.length) no('a cursor for another order')
  let after = sql`q.id > ${(parsed as Obj).i}`
  for (let at = entries.length - 1; at >= 0; at--) {
    const value = keys[at]
    const op = raw(entries[at]!.direction === 'desc' ? '<' : '>')
    const r = raw(`q.k${at}r`)
    let greater: Sql | undefined
    let equal: Sql
    if (value === null) equal = sql`${r} IS NULL`
    else {
      const [rank, column, wanted] =
        typeof value === 'boolean'
          ? [0, raw(`q.k${at}n`), value ? 1 : 0]
          : typeof value === 'number'
            ? [1, raw(`q.k${at}n`), value]
            : typeof value === 'string'
              ? [2, raw(`q.k${at}s`), value]
              : no('a cursor with a value that cannot be ordered')
      greater = sql`(${r} IS NULL OR ${r} ${op} ${raw(String(rank))} OR (${r} = ${raw(String(rank))} AND ${column} ${op} ${wanted}))`
      equal = sql`(${r} = ${raw(String(rank))} AND ${column} = ${wanted})`
    }
    after = greater ? sql`(${greater} OR (${equal} AND ${after}))` : sql`(${equal} AND ${after})`
  }
  return after
}

// ---------------------------------------------------------------------------
// The whole query
// ---------------------------------------------------------------------------

/** The words of a search, as the databases tokenise them: runs of letters and digits. */
export function searchTokens(term: string): string[] {
  return (term.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 32)
}

/** What a perspective shows: the published copies, or the draft where one exists and the published copy otherwise. */
export function visible(names: TableNames, perspective: 'published' | 'draft'): Sql {
  const t = raw(names.documents)
  return perspective === 'published'
    ? sql`SELECT * FROM ${t} WHERE perspective = 'published'`
    : sql`SELECT * FROM ${t} x WHERE x.perspective = 'draft' OR NOT EXISTS (SELECT 1 FROM ${t} y WHERE y.id = x.id AND y.perspective = 'draft')`
}

function localeChain(schema: AnySchema | undefined, form: unknown): { code: string; chain: string[] } {
  if (!schema) no('a locale without the schema')
  if (!isObj(form) || typeof form.code !== 'string') no('a locale without a code')
  const chain = [form.code as string]
  if (form.fallback !== false) {
    if (form.fallback !== undefined && !Array.isArray(form.fallback)) no('a locale fallback')
    for (const item of (form.fallback as unknown[] | undefined) ?? [])
      if (typeof item === 'string') chain.push(item)
      else no('a locale fallback')
    if (schema!.defaultLocale !== undefined) chain.push(schema!.defaultLocale as string)
  }
  // The codes become part of a JSON path, so only the schema's own are let through.
  const known = schema!.locales as readonly string[]
  if (chain.some((code) => !known.includes(code))) no('a locale the schema does not have')
  return { code: form.code as string, chain: [...new Set(chain)] }
}

/** The locale rule for lists of a document-localised type (spec section 05). */
function pickVersions(
  d: Dialect,
  schema: AnySchema,
  code: string,
  chain: readonly string[],
  includeFallback: boolean,
): Sql {
  const fallback = schema.defaultLocale as string | undefined
  const loc = (alias: string) =>
    fallback === undefined ? raw(`${alias}.locale`) : sql`COALESCE(${raw(`${alias}.locale`)}, ${fallback})`
  const wanted = d.truthy(sql`${loc('d')} = ${code}`)
  const rest = chain.slice(1)
  if (!includeFallback || rest.length === 0) return wanted
  const position = (alias: string) =>
    sql`(CASE ${loc(alias)} ${join(
      rest.map((item, at) => sql`WHEN ${item} THEN ${raw(String(at))}`),
      ' ',
    )} END)`
  const group = (alias: string) => raw(`COALESCE(${alias}.translation_key, ${alias}.id)`)
  // A fallback version stands in only when its group has no version in the
  // requested locale, and it is the first one along the chain.
  return sql`(${wanted} OR (${loc('d')} IN (${list(rest)}) AND NOT EXISTS (SELECT 1 FROM v o WHERE o.type = d.type AND ${group('o')} = ${group('d')} AND (${loc('o')} = ${code} OR ${position('o')} < ${position('d')} OR (${position('o')} = ${position('d')} AND o.id < d.id)))))`
}

export interface Translated {
  rows: Sql
  count: Sql | undefined
  /** The page size asked for. The statement reads one row more, to know whether there is another page. */
  limit: number | undefined
  cursorAfter(doc: StoredDocument): string
}

/** What every translated query starts from: the visible rows, and the filter on them. */
interface Filtered {
  types: string[]
  /** `WITH v AS (...)`: the rows the perspective shows. */
  base: Sql
  /** The condition on a row of `v` under the alias `d`. */
  filter: Sql
  locale: { code: string; chain: string[] } | undefined
}

function filtered(
  d: Dialect,
  names: TableNames,
  schema: AnySchema | undefined,
  q: Query,
  options: { search: boolean },
): Filtered {
  const types = [...new Set(typeof q.from === 'string' ? [q.from] : q.from)]
  if (types.length === 0 || types.some((type) => typeof type !== 'string')) no('a query without a type')
  const perspective = q.perspective ?? 'published'
  if (perspective !== 'published' && perspective !== 'draft') no('a perspective')
  const locale = q.locale === undefined ? undefined : localeChain(schema, q.locale)

  let where: unknown = q.where
  let status: string | undefined
  if (isObj(where) && Object.hasOwn(where, '_status')) {
    const { _status, ...rest } = where
    if (perspective !== 'draft' || (_status !== 'draft' && _status !== 'published')) no('_status')
    status = _status as string
    where = Object.keys(rest).length > 0 ? rest : undefined
  }

  const typeSchemas = schema?.types as Record<string, { localized: boolean }> | undefined
  const perType: Sql[] = []
  for (const type of types) {
    const conds: Cond[] = [{ sql: sql`d.type = ${type}`, missing: false }]
    if (locale && typeSchemas && Object.hasOwn(typeSchemas, type) && typeSchemas[type]!.localized)
      conds.push({
        sql: pickVersions(
          d,
          schema!,
          locale.code,
          locale.chain,
          isObj(q.locale) && q.locale.includeFallback === true,
        ),
        missing: false,
      })
    if (where !== undefined)
      conds.push(
        group({ d, schema, type, chain: locale?.chain }, fieldsOf(schema, type) ?? {}, where, [], true),
      )
    const cond = all(d, conds)
    if (cond.constant !== false) perType.push(cond.sql)
  }
  const filters: Sql[] = [perType.length === 0 ? d.FALSE : sql`(${join(perType, ' OR ')})`]
  if (status) filters.push(sql`d.perspective = ${status}`)
  if (q.search !== undefined) {
    if (!options.search || typeof q.search !== 'string') no('search')
    const tokens = searchTokens(q.search)
    if (tokens.length > 0) filters.push(d.matches(names, tokens))
    else if (q.search.trim() !== '') filters.push(d.FALSE)
  }
  const filter = join(filters, ' AND ')
  return { types, base: sql`WITH v AS (${visible(names, perspective)})`, filter, locale }
}

export function translate(
  d: Dialect,
  names: TableNames,
  schema: AnySchema | undefined,
  q: Query,
  options: { search: boolean },
): Translated {
  const { types, base, filter, locale } = filtered(d, names, schema, q, options)
  if (q.orderBy !== undefined && !Array.isArray(q.orderBy)) no('an order that is not a list')
  const entries = (q.orderBy ?? []).map((entry) => sortEntry(d, schema, types, locale?.chain, entry))
  const signature = JSON.stringify(entries.map(({ field, direction }) => ({ field, direction })))
  const keys = entries.flatMap((entry, at) => [
    sql`${entry.rank} AS ${raw(`k${at}r`)}`,
    sql`${entry.num} AS ${raw(`k${at}n`)}`,
    sql`${entry.str} AS ${raw(`k${at}s`)}`,
  ])
  const order = [
    ...entries.flatMap((entry, at) => {
      const dir = entry.direction === 'desc' ? 'DESC' : 'ASC'
      return [`(q.k${at}r IS NULL)`, `q.k${at}r ${dir}`, `q.k${at}n ${dir}`, `q.k${at}s ${dir}`]
    }),
    'q.id',
  ].join(', ')

  const whole = (value: unknown, what: string): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) no(what)
    return value as number
  }
  const limit = whole(q.limit, 'a limit')
  const offset = whole(q.offset, 'an offset')
  if (q.cursor !== undefined && (typeof q.cursor !== 'string' || offset !== undefined)) no('a cursor')

  const inner = sql`SELECT ${join([raw('d.id, d.rev, d.doc'), ...keys], ', ')} FROM v d WHERE ${filter}`
  const paging = raw(
    `${limit !== undefined ? ` LIMIT ${limit + 1}` : offset ? (d.name === 'sqlite' ? ' LIMIT -1' : '') : ''}${offset ? ` OFFSET ${offset}` : ''}`,
  )
  const after = q.cursor !== undefined ? sql` WHERE ${afterCursor(entries, signature, q.cursor)}` : raw('')
  return {
    rows: sql`${base} SELECT q.id, q.rev, q.doc FROM (${inner}) q${after} ORDER BY ${raw(order)}${paging}`,
    count: q.count ? sql`${base} SELECT COUNT(*) AS n FROM v d WHERE ${filter}` : undefined,
    limit,
    cursorAfter(doc) {
      const k = entries.map((entry) => entry.valueOf(doc) ?? null)
      return toBase64Url(JSON.stringify({ o: signature, k, i: doc._id }))
    },
  }
}

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

export interface TranslatedAggregate {
  /** The page of groups, and one more row when there is a next page. */
  rows: Sql
  limit: number
  /** Turns one row of `rows` into the row core returns. */
  read(row: Record<string, unknown>): AggregateRow
  /** The cursor of the page after this one. */
  cursorAfter(): string
}

const KEY_BASES: Partial<Record<string, Base>> = { ...BASES, reference: 'str' }
const DATE_FIELD_KINDS = new Set(['date', 'datetime'])
const SYSTEM_DATE_COLUMNS: Record<string, string> = { _createdAt: 'created_at', _updatedAt: 'updated_at' }

/** A value read back from the database as a JSON number, or null. */
function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

/**
 * An aggregate query (spec section 05, "Aggregates") as one `GROUP BY`, with
 * the meaning core gives it in `packages/core/src/engine/aggregate.ts`: a key
 * or a measure reads a value only when it has the field's own JSON type.
 */
export function translateAggregate(
  d: Dialect,
  names: TableNames,
  schema: AnySchema | undefined,
  q: Query,
  options: { search: boolean },
): TranslatedAggregate {
  const form = q.aggregate as unknown
  if (!isObj(form) || !schema) no('an aggregate without the schema')
  if (q.search !== undefined || q.select !== undefined || q.count) no('an aggregate with documents')
  const { types, base, filter } = filtered(d, names, schema, q, options)
  if (types.length !== 1) no('an aggregate over several types')
  const fields = fieldsOf(schema, types[0]!) ?? {}

  // The keys, each a column of the inner select.
  const groupBy: GroupByForm[] = []
  const keys: Array<{ field: string; base: Base; expr: Sql }> = []
  for (const entry of (form.groupBy as unknown[] | undefined) ?? []) {
    const item = typeof entry === 'string' ? { field: entry } : entry
    if (!isObj(item) || typeof item.field !== 'string') no('a group')
    const name = item.field as string
    const by = item.by as DatePart | undefined
    if (by !== undefined && !Object.hasOwn(DATE_PART_LENGTH, by)) no('a date part')
    let base: Base
    let expr: Sql
    let date: boolean
    if (Object.hasOwn(SYSTEM_DATE_COLUMNS, name)) {
      base = 'str'
      expr = d.typed({ column: SYSTEM_DATE_COLUMNS[name]! }, 'str')
      date = true
    } else {
      const def = Object.hasOwn(fields, name) ? fields[name]!.def : undefined
      const found = def && !def.localized ? KEY_BASES[def.kind] : undefined
      if (!def || !found) no(`grouping by ${name}`)
      base = found!
      expr = d.typed({ path: def!.kind === 'reference' ? [name, '_ref'] : [name] }, base)
      date = DATE_FIELD_KINDS.has(def!.kind)
    }
    if (by !== undefined) {
      if (!date) no(`grouping ${name} by ${by}`)
      const length = DATE_PART_LENGTH[by]
      expr = sql`(CASE WHEN length(${expr}) >= ${raw(String(length))} THEN substr(${expr}, 1, ${raw(String(length))}) END)`
    }
    keys.push({ field: name, base, expr })
    groupBy.push(by === undefined ? { field: name } : { field: name, by })
  }

  // The measures, over one column per number field.
  const measured = new Map<string, string>()
  const measures: Array<{ measure: AggregateMeasure; field: string; alias: string; expr: Sql }> = []
  for (const measure of AGGREGATE_MEASURES) {
    const list = form[measure] as unknown
    if (list === undefined) continue
    if (!Array.isArray(list)) no(measure)
    for (const name of list as unknown[]) {
      if (typeof name !== 'string') no(measure)
      const def = Object.hasOwn(fields, name as string) ? fields[name as string]!.def : undefined
      if (def?.kind !== 'number' || def.localized) no(`${measure} of ${String(name)}`)
      let column = measured.get(name as string)
      if (!column) {
        column = `m${measured.size}`
        measured.set(name as string, column)
      }
      const value = raw(`s.${column}`)
      const pg = d.name === 'postgres'
      const expr =
        measure === 'sum'
          ? pg
            ? sql`COALESCE(SUM(${value}), 0)::float8`
            : sql`TOTAL(${value})`
          : sql`${raw(measure.toUpperCase())}(${value})${raw(pg ? '::float8' : '')}`
      measures.push({ measure, field: name as string, alias: `a${measures.length}`, expr })
    }
  }

  // The order of the groups, then their keys.
  if (q.orderBy !== undefined && !Array.isArray(q.orderBy)) no('an order that is not a list')
  const order: OrderByForm[] = []
  const sorted = (column: string, base: Base) => (base === 'str' ? d.ordered(raw(column)) : raw(column))
  const by = (expr: Sql, direction: 'asc' | 'desc') =>
    sql`(${expr} IS NULL), ${expr} ${raw(direction.toUpperCase())}`
  const orderParts: Sql[] = []
  for (const entry of q.orderBy ?? []) {
    if (!isObj(entry) || typeof entry.field !== 'string') no('an order without a field')
    const direction = entry.direction ?? 'asc'
    if (direction !== 'asc' && direction !== 'desc') no('an order direction')
    const target = entry.field
    const dot = target.indexOf('.')
    const head = dot < 0 ? target : target.slice(0, dot)
    const tail = dot < 0 ? '' : target.slice(dot + 1)
    const key = head === 'group' ? keys.findIndex((k) => k.field === tail) : -1
    const measure = measures.find((m) => m.measure === head && m.field === tail)
    if (target === 'count') orderParts.push(by(raw('q.n'), direction))
    else if (key >= 0) orderParts.push(by(sorted(`q.g${key}`, keys[key]!.base), direction))
    else if (measure) orderParts.push(by(raw(`q.${measure.alias}`), direction))
    else no(`ordering an aggregate by ${target}`)
    order.push({ field: target, direction })
  }
  for (const [at, key] of keys.entries()) orderParts.push(by(sorted(`q.g${at}`, key.base), 'asc'))

  const signature = aggregateSignature(groupBy, order)
  const limit = q.limit ?? AGGREGATE_DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 0) no('a limit')
  let start = q.offset ?? 0
  if (!Number.isInteger(start) || start < 0) no('an offset')
  if (q.cursor !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fromBase64Url(String(q.cursor)))
    } catch {
      no('a cursor this store did not issue')
    }
    if (
      !isObj(parsed) ||
      parsed.a !== signature ||
      typeof parsed.n !== 'number' ||
      !Number.isInteger(parsed.n)
    )
      no('a cursor for another aggregate')
    start = (parsed as Obj).n as number
  }

  const inner = join(
    [
      ...keys.map((key, at) => sql`${key.expr} AS ${raw(`g${at}`)}`),
      ...[...measured].map(([name, column]) => sql`${d.typed({ path: [name] }, 'num')} AS ${raw(column)}`),
      raw('1 AS one'),
    ],
    ', ',
  )
  const groups = keys.map((_key, at) => raw(`s.g${at}`))
  const outer = join(
    [
      ...groups.map((column, at) => sql`${column} AS ${raw(`g${at}`)}`),
      raw('COUNT(*) AS n'),
      ...measures.map((m) => sql`${m.expr} AS ${raw(m.alias)}`),
    ],
    ', ',
  )
  const grouping = groups.length > 0 ? sql` GROUP BY ${join(groups, ', ')}` : raw('')
  const ordering = orderParts.length > 0 ? sql` ORDER BY ${join(orderParts, ', ')}` : raw('')
  const paging = raw(` LIMIT ${limit + 1}${start ? ` OFFSET ${start}` : ''}`)
  return {
    rows: sql`${base} SELECT * FROM (SELECT ${outer} FROM (SELECT ${inner} FROM v d WHERE ${filter}) s${grouping}) q${ordering}${paging}`,
    limit,
    read(row) {
      const group: Record<string, GroupValue> = {}
      for (const [at, key] of keys.entries()) {
        const value = row[`g${at}`]
        group[key.field] =
          value === null || value === undefined
            ? null
            : key.base === 'num'
              ? Number(value)
              : key.base === 'bool'
                ? Number(value) === 1
                : String(value)
      }
      const out: AggregateRow = { group, count: Number(row.n) }
      for (const m of measures) {
        const value = numberOrNull(row[m.alias])
        out[m.measure] ??= {}
        const into = out[m.measure] as Record<string, number | null>
        into[m.field] = m.measure === 'sum' ? (value ?? 0) : value
      }
      return out
    },
    cursorAfter: () => aggregateCursor(signature, start + limit),
  }
}
