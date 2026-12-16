/**
 * Runtime checking of the JSON query form (spec section 05): the same rules
 * the compiler applies to the typed builder, for callers that have no
 * compiler. Every failure is an `invalid_query` error with a path.
 */
import type { Perspective } from '../document.js'
import type { Path } from '../errors.js'
import {
  DEFAULT_SELECT_DEPTH,
  isReferencedBySelection,
  type Query,
  type ReferencedByForm,
  type SelectForm,
} from '../query/form.js'
import type { AnyField, FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { type AggregatePlan, compileAggregate } from './aggregate.js'
import { checkLocale, type LocaleContext } from './locale.js'
import { type CompiledOrder, compileOrder } from './order.js'
import { bad, isObj, isReferenceField, type Obj, own, SYSTEM_FIELDS, typeOf } from './util.js'
import { type CompiledWhere, compileWhere, compileWhereForTypes } from './where.js'

export interface CheckOptions {
  /** How many references deep a selection may go. Defaults to 5. */
  maxDepth?: number
}

const QUERY_KEYS = new Set([
  'from',
  'where',
  'select',
  'orderBy',
  'limit',
  'offset',
  'cursor',
  'locale',
  'perspective',
  'search',
  'count',
  'raw',
  'richText',
  'stega',
  'aggregate',
])

/** Keys that shape or count documents, which an aggregate query does not return. */
const NOT_WITH_AGGREGATE = ['select', 'search', 'count', 'raw', 'richText', 'stega'] as const

const REFERENCED_BY_KEYS = new Set(['type', 'field', 'where', 'select', 'orderBy', 'limit', 'count'])

/** A checked query, with everything the engine needs already compiled. */
export interface QueryPlan {
  /** The query with defaults filled in and filter values normalised. */
  query: Query
  /** The queried types, in the order given. */
  types: string[]
  /** Several types: the selection is keyed by type name and rows carry `_type`. */
  multi: boolean
  /** By type. A type the filter does not fit is absent and matches nothing. */
  where: Map<string, CompiledWhere> | undefined
  /** The top-level `_status` of the filter: only drafts, or only documents without one. */
  status: 'draft' | 'published' | undefined
  order: CompiledOrder
  locale: LocaleContext | undefined
  perspective: Perspective
  /** Set for an aggregate query, whose `orderBy` and paging are the groups'. */
  aggregate: AggregatePlan | undefined
}

interface SelectContext {
  schema: AnySchema
  locale: LocaleContext | undefined
  maxDepth: number
}

function count(value: unknown, name: string, path: Path): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    bad(`"${name}" must be a whole number, zero or more.`, path)
  return value
}

function flag(value: unknown, name: string, path: Path): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') bad(`"${name}" must be true or false.`, path)
  return value as boolean | undefined
}

// ---------------------------------------------------------------------------
// Selections
// ---------------------------------------------------------------------------

function star(value: unknown, path: Path): void {
  if (value !== true) bad('"*" takes true.', path)
}

/** A selection on documents: of one type, or keyed by type name for several. */
function checkDocSelect(
  ctx: SelectContext,
  typeNames: readonly string[],
  select: unknown,
  path: Path,
  depth: number,
): void {
  if (!isObj(select)) bad('A selection must be an object.', path)
  if (typeNames.length > 1) {
    for (const [key, value] of Object.entries(select)) {
      const at = [...path, key]
      if (key === '*') star(value, at)
      else if (!typeNames.includes(key))
        bad(
          `A selection across several types is keyed by type name. "${key}" is not one of: ${typeNames.join(', ')}.`,
          at,
        )
      else if (value !== true) checkDocSelect(ctx, [key], value, at, depth)
    }
    return
  }
  const typeName = typeNames[0]!
  const fields = typeOf(ctx.schema, typeName)?.fields ?? {}
  for (const [key, value] of Object.entries(select)) {
    const at = [...path, key]
    const field = own<AnyField>(fields, key)
    if (key === '*') star(value, at)
    else if (field) checkFieldSelect(ctx, field.def, value, at, depth)
    else if (Object.hasOwn(SYSTEM_FIELDS, key)) {
      if (value !== true) bad(`"${key}" is a system field and takes true.`, at)
    } else if (isReferencedBySelection(value)) {
      if (key.startsWith('$') || key.startsWith('_'))
        bad('A name for a reverse lookup cannot start with "$" or "_".', at)
      checkReferencedBy(ctx, typeName, value, at, depth)
    } else bad(`"${key}" is not a field of "${typeName}".`, at)
  }
}

function checkFields(
  ctx: SelectContext,
  fields: Record<string, AnyField>,
  select: unknown,
  path: Path,
  depth: number,
): void {
  if (!isObj(select)) bad('A selection must be true or an object.', path)
  for (const [key, value] of Object.entries(select)) {
    const at = [...path, key]
    const field = own(fields, key)
    if (key === '*') star(value, at)
    else if (field) checkFieldSelect(ctx, field.def, value, at, depth)
    // A list item's `_key` and a member's `_type` are always returned; naming them is allowed.
    else if (key === '_key' || key === '_type') {
      if (value !== true) bad(`"${key}" is returned with the item and takes true.`, at)
    } else bad(`"${key}" is not a field here.`, at)
  }
}

/** Unions and rich text: keys are tags. */
function checkTags(
  ctx: SelectContext,
  members: Record<string, AnyField>,
  select: unknown,
  path: Path,
  depth: number,
): void {
  if (!isObj(select)) bad('A selection must be true or an object keyed by tag.', path)
  for (const [key, value] of Object.entries(select)) {
    const at = [...path, key]
    const member = own(members, key)
    if (key === '*') star(value, at)
    else if (!member)
      bad(`"${key}" is not one of the tags here. The tags are: ${Object.keys(members).join(', ')}.`, at)
    else if (value !== true) checkFields(ctx, member.def.fields ?? {}, value, at, depth)
  }
}

function checkFieldSelect(
  ctx: SelectContext,
  def: Readonly<FieldDef>,
  select: unknown,
  path: Path,
  depth: number,
): void {
  if (select === true) return
  if (isReferencedBySelection(select)) bad('This name is a field, so it cannot hold a reverse lookup.', path)
  switch (def.kind) {
    case 'object':
      checkFields(ctx, def.fields ?? {}, select, path, depth)
      return
    case 'union':
      checkTags(ctx, def.members ?? {}, select, path, depth)
      return
    case 'richText':
      checkTags(ctx, { ...def.blocks, ...def.annotations }, select, path, depth)
      return
    case 'reference': {
      if (depth + 1 > ctx.maxDepth)
        bad(`This selection follows references more than ${ctx.maxDepth} levels deep.`, path)
      checkDocSelect(ctx, def.to ?? [], select, path, depth + 1)
      return
    }
    case 'array': {
      const item = def.of?.def
      if (item && (item.kind === 'object' || item.kind === 'union' || item.kind === 'reference')) {
        checkFieldSelect(ctx, item, select, path, depth)
        return
      }
      bad('A list of plain values can only be selected whole, with true.', path)
      break
    }
    default:
      bad(`A ${def.kind} field can only be selected whole, with true.`, path)
  }
}

/** The pieces of a reverse lookup the engine compiles once and reuses for every row. */
export interface ReferencedByPlan {
  where: CompiledWhere | undefined
  order: CompiledOrder
}

function checkReferencedBy(
  ctx: SelectContext,
  target: string,
  value: { $referencedBy: unknown },
  path: Path,
  depth: number,
): ReferencedByPlan {
  const at = [...path, '$referencedBy']
  const form = value.$referencedBy
  if (!isObj(form)) bad('"$referencedBy" must be an object with "type" and "field".', at)
  if (Object.keys(value).length > 1) bad('"$referencedBy" must be the only key.', path)
  for (const key of Object.keys(form))
    if (!REFERENCED_BY_KEYS.has(key)) bad(`"${key}" is not an option of a reverse lookup.`, [...at, key])
  const type = typeof form.type === 'string' ? typeOf(ctx.schema, form.type) : undefined
  if (!type) bad(`"${String(form.type)}" is not a type in the schema.`, [...at, 'type'])
  const field = typeof form.field === 'string' ? own<AnyField>(type.fields, form.field) : undefined
  if (!field) bad(`"${String(form.field)}" is not a field of "${type.name}".`, [...at, 'field'])
  const to = field.def.kind === 'array' ? field.def.of?.def.to : field.def.to
  if (!isReferenceField(field.def))
    bad(`"${String(form.field)}" on "${type.name}" is not a reference field.`, [...at, 'field'])
  if (!to?.includes(target))
    bad(`"${String(form.field)}" on "${type.name}" cannot point at a "${target}".`, [...at, 'field'])
  count(form.limit, 'limit', [...at, 'limit'])
  flag(form.count, 'count', [...at, 'count'])
  if (form.select !== undefined) {
    if (depth + 1 > ctx.maxDepth)
      bad(`This selection follows references more than ${ctx.maxDepth} levels deep.`, [...at, 'select'])
    checkDocSelect(ctx, [type.name], form.select, [...at, 'select'], depth + 1)
  }
  return {
    where:
      form.where === undefined
        ? undefined
        : compileWhere(ctx.schema, type.name, form.where, { locale: ctx.locale, path: [...at, 'where'] }),
    order: compileOrder(ctx.schema, [type.name], form.orderBy, {
      locale: ctx.locale,
      path: [...at, 'orderBy'],
    }),
  }
}

/** Compile the filter and order of a reverse lookup that has already passed the check. */
export function planReferencedBy(
  schema: AnySchema,
  locale: LocaleContext | undefined,
  form: ReferencedByForm,
): ReferencedByPlan {
  return {
    where: form.where === undefined ? undefined : compileWhere(schema, form.type, form.where, { locale }),
    order: compileOrder(schema, [form.type], form.orderBy, { locale }),
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Check a query against the schema and compile it. */
export function planQuery(schema: AnySchema, input: unknown, opts: CheckOptions = {}): QueryPlan {
  if (!isObj(input)) bad('A query must be an object with "from".', [])
  for (const key of Object.keys(input))
    if (!QUERY_KEYS.has(key)) bad(`"${key}" is not part of a query.`, [key])
  const raw = input as Obj

  const names = typeof raw.from === 'string' ? [raw.from] : raw.from
  if (!Array.isArray(names) || names.length === 0)
    bad('"from" must be a type name or a list of type names.', ['from'])
  for (const name of names)
    if (typeof name !== 'string' || !typeOf(schema, name))
      bad(`"${String(name)}" is not a type in the schema.`, ['from'])
  const types = [...new Set(names as string[])]
  const multi = types.length > 1

  const perspective = raw.perspective ?? 'published'
  if (perspective !== 'published' && perspective !== 'draft')
    bad('"perspective" must be "published" or "draft".', ['perspective'])

  const locale = raw.locale === undefined ? undefined : checkLocale(schema, raw.locale)
  // `_status` is not stored. It says which copy the draft perspective shows, so it is taken out here.
  let status: QueryPlan['status']
  let whereRaw: unknown = raw.where
  if (isObj(whereRaw) && Object.hasOwn(whereRaw, '_status')) {
    const { _status, ...rest } = whereRaw
    if (_status !== 'draft' && _status !== 'published')
      bad('"_status" must be "draft" or "published".', ['where', '_status'])
    if (perspective !== 'draft')
      bad('"_status" can only be filtered on in the draft perspective.', ['where', '_status'])
    status = _status
    whereRaw = Object.keys(rest).length > 0 ? rest : undefined
  }
  const where = whereRaw === undefined ? undefined : compileWhereForTypes(schema, types, whereRaw, { locale })
  const aggregating = raw.aggregate !== undefined
  if (aggregating) {
    if (multi) bad('An aggregate query reads one type.', ['from'])
    for (const key of NOT_WITH_AGGREGATE)
      if (raw[key] !== undefined) bad(`"${key}" cannot be used with "aggregate".`, [key])
  }
  const order = compileOrder(schema, types, aggregating ? undefined : raw.orderBy, { locale })
  if (raw.select !== undefined)
    checkDocSelect(
      { schema, locale, maxDepth: opts.maxDepth ?? DEFAULT_SELECT_DEPTH },
      types,
      raw.select,
      ['select'],
      0,
    )

  const limit = count(raw.limit, 'limit', ['limit'])
  const offset = count(raw.offset, 'offset', ['offset'])
  if (raw.cursor !== undefined) {
    if (typeof raw.cursor !== 'string' || raw.cursor === '') bad('"cursor" must be a string.', ['cursor'])
    if (offset !== undefined) bad('Use "cursor" or "offset", not both.', ['cursor'])
    if (!aggregating) order.after(raw.cursor, ['cursor'])
  }
  const aggregate = aggregating
    ? compileAggregate(schema, types[0]!, {
        aggregate: raw.aggregate,
        orderBy: raw.orderBy,
        limit,
        offset,
        cursor: raw.cursor,
      })
    : undefined
  if (raw.search !== undefined && typeof raw.search !== 'string')
    bad('"search" must be a string.', ['search'])
  flag(raw.count, 'count', ['count'])
  flag(raw.raw, 'raw', ['raw'])
  flag(raw.stega, 'stega', ['stega'])
  if (raw.richText !== undefined && raw.richText !== 'markdown')
    bad('"richText" must be "markdown" when given.', ['richText'])

  const query: Query = { from: multi ? types : types[0]! }
  const whereForm = where?.values().next().value?.form
  if (whereForm) query.where = whereForm
  if (status) query.where = { ...query.where, _status: status }
  if (raw.select !== undefined) query.select = raw.select as SelectForm
  if (order.form.length > 0) query.orderBy = order.form
  if (aggregate && aggregate.order.length > 0) query.orderBy = aggregate.order
  if (limit !== undefined) query.limit = limit
  if (aggregate) query.limit = aggregate.limit
  if (offset !== undefined) query.offset = offset
  if (raw.cursor !== undefined) query.cursor = raw.cursor as string
  if (raw.locale !== undefined) query.locale = raw.locale as NonNullable<Query['locale']>
  query.perspective = perspective
  if (raw.search !== undefined) query.search = raw.search as string
  if (raw.count !== undefined) query.count = raw.count as boolean
  if (raw.raw !== undefined) query.raw = raw.raw as boolean
  if (raw.richText !== undefined) query.richText = 'markdown'
  if (raw.stega === true) query.stega = true
  if (aggregate) query.aggregate = aggregate.form

  return { query, types, multi, where, status, order, locale, perspective, aggregate }
}

/**
 * Check a JSON query against the schema with the rules the compiler applies
 * to the typed builder. Returns the query with defaults filled in and filter
 * values normalised, or throws `invalid_query`.
 */
export function checkQuery(schema: AnySchema, query: unknown, opts: CheckOptions = {}): Query {
  return planQuery(schema, query, opts).query
}
