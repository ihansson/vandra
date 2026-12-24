/**
 * Filters: checking a `where` against the schema and turning it into a
 * predicate. Checking and compiling are one pass, so the runtime rules cannot
 * drift from what the engine actually evaluates. They mirror the `Where` type
 * in `query/typed.ts`.
 */
import { isDate, type StoredDocument, toDatetime } from '../document.js'
import { isVandraError, type Path } from '../errors.js'
import { WHERE_OPERATORS, type WhereForm, type WhereOperator } from '../query/form.js'
import type { AnyField, FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { collapse, type LocaleContext } from './locale.js'
import { bad, isObj, type Obj, own, SYSTEM_FIELDS, typeOf } from './util.js'

/** What a predicate needs from outside the document: the targets of its references. */
export interface MatchEnv {
  target(id: string): StoredDocument | undefined
}

/**
 * Finds the documents of one type that a filter through a reference may see
 * and that pass it. Only `form` and `match` of the inner filter are needed,
 * since it never goes through a reference itself.
 */
export type FindTargets = (
  type: string,
  filter: { form: WhereForm; match(doc: Obj, env: MatchEnv): boolean },
) => Promise<string[]>

export interface CompiledWhere {
  match(doc: Obj, env: MatchEnv): boolean
  /** The ids `match` will ask `env.target` for. Empty unless the filter goes through a reference. */
  targets(doc: Obj): string[]
  readonly needsTargets: boolean
  /** The filter with values normalised, for example datetimes in the stored form. */
  readonly form: WhereForm
  /**
   * `form` with each filter through a reference replaced by the ids of the
   * targets that pass it, which a store can run. It means the same, whatever
   * `$not` or `$or` it sits under, because a missing target never passes.
   */
  resolve(find: FindTargets): Promise<WhereForm>
}

type Test = (value: unknown, env: MatchEnv) => boolean
type Collect = (value: unknown, out: Set<string>) => void

interface Part {
  test: Test
  collect?: Collect
  form: unknown
  /** Set when the form goes through a reference. See `CompiledWhere.resolve`. */
  resolve?: (find: FindTargets) => Promise<unknown>
}

interface Context {
  schema: AnySchema
  locale: LocaleContext | undefined
}

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

type Normalise = (value: unknown, path: Path) => string | number | boolean

interface ScalarSpec {
  label: string
  ops: ReadonlySet<WhereOperator>
  normalise: Normalise
}

const EQUALITY: WhereOperator[] = ['eq', 'ne', 'in', 'nin', 'exists']
const COMPARISON: WhereOperator[] = [...EQUALITY, 'lt', 'lte', 'gt', 'gte']
const EXISTS_ONLY: ReadonlySet<WhereOperator> = new Set(['exists'])

function describe(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'a list' : `a ${typeof value}`
}

function typed(expected: 'string' | 'number' | 'boolean'): Normalise {
  return (value, path) => {
    if (typeof value !== expected || (expected === 'number' && !Number.isFinite(value)))
      bad(`Expected a ${expected}, got ${describe(value)}.`, path)
    return value as string | number | boolean
  }
}

const datetime: Normalise = (value, path) => {
  if (typeof value !== 'string') bad(`Expected a datetime string, got ${describe(value)}.`, path)
  try {
    return toDatetime(value)
  } catch {
    return bad(`"${value}" is not a valid datetime.`, path)
  }
}

const date: Normalise = (value, path) => {
  if (typeof value !== 'string') bad(`Expected a date string, got ${describe(value)}.`, path)
  if (isDate(value)) return value
  try {
    return toDatetime(value).slice(0, 10)
  } catch {
    return bad(`"${value}" is not a valid date. Use YYYY-MM-DD.`, path)
  }
}

function oneOf(values: readonly string[], what: string): Normalise {
  return (value, path) => {
    if (typeof value !== 'string' || !values.includes(value))
      bad(`${JSON.stringify(value)} is not ${what}. Expected one of: ${values.join(', ')}.`, path)
    return value
  }
}

function scalarSpec(def: Readonly<FieldDef>): ScalarSpec | undefined {
  switch (def.kind) {
    case 'string':
      return {
        label: 'string',
        ops: new Set([...COMPARISON, 'contains', 'startsWith']),
        normalise: typed('string'),
      }
    case 'number':
      return { label: 'number', ops: new Set(COMPARISON), normalise: typed('number') }
    case 'boolean':
      return { label: 'boolean', ops: new Set(EQUALITY), normalise: typed('boolean') }
    case 'datetime':
      return { label: 'datetime', ops: new Set(COMPARISON), normalise: datetime }
    case 'date':
      return { label: 'date', ops: new Set(COMPARISON), normalise: date }
    case 'enum':
      return {
        label: 'enum',
        ops: new Set(EQUALITY),
        normalise: oneOf(def.values ?? [], 'a value of this enum'),
      }
    default:
      return undefined
  }
}

function systemSpec(schema: AnySchema, name: string): ScalarSpec {
  const kind = SYSTEM_FIELDS[name]
  if (kind === 'datetime') return { label: 'datetime', ops: new Set(COMPARISON), normalise: datetime }
  if (kind === 'type')
    return {
      label: 'type name',
      ops: new Set(EQUALITY),
      normalise: oneOf(Object.keys(schema.types), 'a type in the schema'),
    }
  return { label: 'string', ops: new Set(EQUALITY), normalise: typed('string') }
}

const ID_SPEC: ScalarSpec = { label: 'id', ops: new Set(EQUALITY), normalise: typed('string') }

function comparable(value: unknown, against: unknown): boolean {
  return typeof value === typeof against && (typeof value === 'string' || typeof value === 'number')
}

/** Operators on one value. Every operator given must hold. */
function operators(
  ops: Obj,
  allowed: ReadonlySet<WhereOperator>,
  label: string,
  normalise: Normalise,
  path: Path,
): Part {
  const tests: Array<(value: unknown) => boolean> = []
  const form: Obj = {}
  for (const [name, raw] of Object.entries(ops)) {
    if (raw === undefined) continue
    const at = [...path, name]
    if (!(WHERE_OPERATORS as readonly string[]).includes(name))
      bad(`"${name}" is not a filter operator. The operators are ${WHERE_OPERATORS.join(', ')}.`, at)
    const op = name as WhereOperator
    if (!allowed.has(op)) bad(`"${op}" cannot be used on a ${label} field.`, at)
    switch (op) {
      case 'exists': {
        if (typeof raw !== 'boolean') bad('"exists" takes true or false.', at)
        tests.push((value) => (value !== undefined) === raw)
        form[op] = raw
        break
      }
      case 'in':
      case 'nin': {
        if (!Array.isArray(raw)) bad(`"${op}" takes a list of values.`, at)
        const list = raw.map((item) => normalise(item, at))
        tests.push(op === 'in' ? (value) => list.includes(value as never) : (v) => !list.includes(v as never))
        form[op] = list
        break
      }
      case 'contains':
      case 'startsWith': {
        if (typeof raw !== 'string') bad(`"${op}" takes a string.`, at)
        tests.push(
          op === 'contains'
            ? (value) => typeof value === 'string' && value.includes(raw)
            : (value) => typeof value === 'string' && value.startsWith(raw),
        )
        form[op] = raw
        break
      }
      default: {
        const wanted = normalise(raw, at) as number
        form[op] = wanted
        if (op === 'eq') tests.push((value) => value === wanted)
        else if (op === 'ne') tests.push((value) => value !== wanted)
        else if (op === 'lt') tests.push((value) => comparable(value, wanted) && (value as number) < wanted)
        else if (op === 'lte') tests.push((v) => comparable(v, wanted) && (v as number) <= wanted)
        else if (op === 'gt') tests.push((value) => comparable(value, wanted) && (value as number) > wanted)
        else tests.push((value) => comparable(value, wanted) && (value as number) >= wanted)
      }
    }
  }
  return { test: (value) => tests.every((test) => test(value)), form }
}

/** A scalar filter: operators, or a bare value as shorthand for `eq`. */
function scalarPart(spec: ScalarSpec, value: unknown, path: Path): Part {
  if (isObj(value)) return operators(value, spec.ops, spec.label, spec.normalise, path)
  const wanted = spec.normalise(value, path)
  return { test: (stored) => stored === wanted, form: wanted }
}

// ---------------------------------------------------------------------------
// Fields by kind
// ---------------------------------------------------------------------------

const noValue: Normalise = (_value, path) => bad('This field can only be tested with "exists".', path)

function arrayPart(def: Readonly<FieldDef>, value: unknown, path: Path): Part {
  if (!isObj(value)) bad('A list field takes operators: { contains: value } or { exists: true }.', path)
  const item = def.of?.def
  const itemSpec = item ? scalarSpec(item) : undefined
  const isRef = item?.kind === 'reference'
  const { contains, ...rest } = value
  const part = operators(rest, EXISTS_ONLY, 'list', noValue, path)
  if (contains === undefined) return part
  const at = [...path, 'contains']
  if (!itemSpec && !isRef) bad('"contains" works on lists of scalars and lists of references.', at)
  const wanted = isRef ? ID_SPEC.normalise(contains, at) : itemSpec!.normalise(contains, at)
  const has = isRef
    ? (list: unknown[]) => list.some((entry) => isObj(entry) && entry._ref === wanted)
    : (list: unknown[]) => list.includes(wanted)
  return {
    test: (stored, env) => part.test(stored, env) && Array.isArray(stored) && has(stored),
    form: { ...(part.form as Obj), contains: wanted },
  }
}

function referencePart(
  ctx: Context,
  def: Readonly<FieldDef>,
  value: unknown,
  path: Path,
  deep: boolean,
): Part {
  const idOf = (stored: unknown) =>
    isObj(stored) && typeof stored._ref === 'string' ? stored._ref : undefined
  if (!isObj(value)) {
    const wanted = ID_SPEC.normalise(value, path)
    return { test: (stored) => idOf(stored) === wanted, form: wanted }
  }
  const { _id, ...rest } = value
  const idPart = _id === undefined ? undefined : scalarPart(ID_SPEC, _id, [...path, '_id'])
  const form: Obj = idPart ? { _id: idPart.form } : {}
  const restKeys = Object.keys(rest).filter((key) => rest[key] !== undefined)
  if (restKeys.length === 0) return { test: (stored, env) => !idPart || idPart.test(idOf(stored), env), form }
  if (!deep)
    bad('A filter goes through a reference one level deep. Here only "_id" can be tested.', [
      ...path,
      restKeys[0]!,
    ])

  // The filter must fit at least one of the types the reference can point at.
  const byType = new Map<string, Group>()
  let firstError: unknown
  for (const target of def.to ?? []) {
    const type = typeOf(ctx.schema, target)
    if (!type) continue
    try {
      byType.set(
        target,
        group(ctx, type.fields, rest, path, {
          combinators: false,
          system: true,
          deep: false,
          owner: `"${target}"`,
        }),
      )
    } catch (error) {
      if (!isVandraError(error)) throw error
      firstError ??= error
    }
  }
  const first = byType.values().next().value
  if (!first) throw firstError
  Object.assign(form, first.form)
  return {
    test(stored, env) {
      const id = idOf(stored)
      if (idPart && !idPart.test(id, env)) return false
      const target = id === undefined ? undefined : env.target(id)
      const compiled = target && byType.get(target._type)
      return compiled ? compiled.test(target, env) : false
    },
    collect(stored, out) {
      const id = idOf(stored)
      if (id !== undefined) out.add(id)
    },
    form,
    async resolve(find) {
      const found = await Promise.all(
        [...byType].map(([type, inner]) => find(type, { form: inner.form, match: inner.test })),
      )
      const ids = found.flat()
      const given = idPart?.form
      const ops = isObj(given) ? given : given === undefined ? {} : { eq: given }
      const among = Array.isArray(ops.in) ? ops.in : undefined
      return { _id: { ...ops, in: among ? ids.filter((id) => among.includes(id)) : ids } }
    },
  }
}

function fieldPart(ctx: Context, def: Readonly<FieldDef>, value: unknown, path: Path, deep: boolean): Part {
  const spec = scalarSpec(def)
  if (spec) return scalarPart(spec, value, path)
  switch (def.kind) {
    case 'object': {
      if (!isObj(value)) bad('An object field takes a filter on its own fields.', path)
      const inner = group(ctx, def.fields ?? {}, value, path, {
        combinators: false,
        system: false,
        deep,
        owner: 'this object',
      })
      return {
        test: (stored, env) => inner.test(isObj(stored) ? stored : {}, env),
        collect: (stored, out) => inner.collect(isObj(stored) ? stored : {}, out),
        form: inner.form,
        ...(inner.needsTargets ? { resolve: inner.resolve } : {}),
      }
    }
    case 'array':
      return arrayPart(def, value, path)
    case 'reference':
      return referencePart(ctx, def, value, path, deep)
    default: {
      if (!isObj(value)) bad(`A ${def.kind} field can only be tested with { exists: true or false }.`, path)
      return operators(value, EXISTS_ONLY, def.kind, noValue, path)
    }
  }
}

/**
 * A localised field holds one value per locale. With a locale the filter sees
 * the value a query in that locale would return. Without one it matches when
 * any locale's value does.
 */
function localised(ctx: Context, part: Part): Part {
  const candidates = (stored: unknown): unknown[] => {
    if (ctx.locale) {
      const value = collapse(stored, ctx.locale)
      return value === undefined ? [] : [value]
    }
    return isObj(stored) ? Object.values(stored).filter((value) => value !== undefined) : []
  }
  const out: Part = {
    test(stored, env) {
      const values = candidates(stored)
      return values.length > 0 ? values.some((value) => part.test(value, env)) : part.test(undefined, env)
    },
    form: part.form,
  }
  const { collect } = part
  if (collect)
    out.collect = (stored, ids) => {
      for (const value of candidates(stored)) collect(value, ids)
    }
  if (part.resolve) out.resolve = part.resolve
  return out
}

// ---------------------------------------------------------------------------
// Groups of fields
// ---------------------------------------------------------------------------

interface Group {
  test(container: Obj, env: MatchEnv): boolean
  collect(container: Obj, out: Set<string>): void
  form: WhereForm
  needsTargets: boolean
  resolve(find: FindTargets): Promise<WhereForm>
}

interface GroupOptions {
  combinators: boolean
  system: boolean
  deep: boolean
  /** Named in "not a field of ..." errors. */
  owner: string
}

function group(
  ctx: Context,
  fields: Record<string, AnyField>,
  form: unknown,
  path: Path,
  opts: GroupOptions,
): Group {
  if (!isObj(form)) bad(`A filter must be an object, got ${describe(form)}.`, path)
  const tests: Array<(container: Obj, env: MatchEnv) => boolean> = []
  const collectors: Array<(container: Obj, out: Set<string>) => void> = []
  const out: Obj = {}
  /** The keys whose form goes through a reference, with what replaces it. */
  const resolvers: Array<[string, (find: FindTargets) => Promise<unknown>]> = []
  const sub = (value: unknown, at: Path): Group => {
    const inner = group(ctx, fields, value, at, opts)
    if (inner.needsTargets) collectors.push(inner.collect)
    return inner
  }

  for (const [key, value] of Object.entries(form)) {
    if (value === undefined) continue
    const at = [...path, key]
    if (key === '$and' || key === '$or') {
      if (!opts.combinators) bad(`"${key}" can only be used at the top level of a filter.`, at)
      if (!Array.isArray(value)) bad(`"${key}" takes a list of filters.`, at)
      const inner = value.map((item, index) => sub(item, [...at, String(index)]))
      tests.push(
        key === '$and'
          ? (container, env) => inner.every((item) => item.test(container, env))
          : (container, env) => inner.some((item) => item.test(container, env)),
      )
      out[key] = inner.map((item) => item.form)
      if (inner.some((item) => item.needsTargets))
        resolvers.push([key, (find) => Promise.all(inner.map((item) => item.resolve(find)))])
    } else if (key === '$not') {
      if (!opts.combinators) bad('"$not" can only be used at the top level of a filter.', at)
      const inner = sub(value, at)
      tests.push((container, env) => !inner.test(container, env))
      out[key] = inner.form
      if (inner.needsTargets) resolvers.push([key, inner.resolve])
    } else if (key.startsWith('$')) {
      bad(`"${key}" is not a filter combinator. Use $and, $or or $not.`, at)
    } else if (opts.system && Object.hasOwn(SYSTEM_FIELDS, key)) {
      const part = scalarPart(systemSpec(ctx.schema, key), value, at)
      tests.push((container, env) => part.test(container[key], env))
      out[key] = part.form
    } else {
      const field = own(fields, key)
      if (!field) bad(`"${key}" is not a field of ${opts.owner}.`, at)
      const plain = fieldPart(ctx, field.def, value, at, opts.deep)
      const part = field.def.localized ? localised(ctx, plain) : plain
      tests.push((container, env) => part.test(container[key], env))
      const { collect } = part
      if (collect) collectors.push((container, ids) => collect(container[key], ids))
      out[key] = part.form
      if (part.resolve) resolvers.push([key, part.resolve])
    }
  }

  return {
    test: (container, env) => tests.every((test) => test(container, env)),
    collect(container, ids) {
      for (const collect of collectors) collect(container, ids)
    },
    form: out as WhereForm,
    needsTargets: collectors.length > 0,
    async resolve(find) {
      const replaced = await Promise.all(
        resolvers.map(async ([key, resolve]) => [key, await resolve(find)] as const),
      )
      return { ...out, ...Object.fromEntries(replaced) } as WhereForm
    },
  }
}

/**
 * Check a filter against documents of one type and compile it. Throws
 * `invalid_query` with the path of the first thing that does not fit.
 */
export function compileWhere(
  schema: AnySchema,
  typeName: string,
  form: unknown,
  opts: { locale?: LocaleContext | undefined; path?: Path } = {},
): CompiledWhere {
  const path = opts.path ?? ['where']
  const type = typeOf(schema, typeName)
  if (!type) bad(`"${typeName}" is not a type in the schema.`, path)
  const compiled = group({ schema, locale: opts.locale }, type.fields, form, path, {
    combinators: true,
    system: true,
    deep: true,
    owner: `"${typeName}"`,
  })
  return {
    match: compiled.test,
    targets(doc) {
      if (!compiled.needsTargets) return []
      const ids = new Set<string>()
      compiled.collect(doc, ids)
      return [...ids]
    },
    needsTargets: compiled.needsTargets,
    form: compiled.form,
    resolve: compiled.resolve,
  }
}

/**
 * Compile one filter for a query on several types. As with the `Where` type,
 * the filter has to fit at least one of them. Types it does not fit match
 * nothing.
 */
export function compileWhereForTypes(
  schema: AnySchema,
  typeNames: readonly string[],
  form: unknown,
  opts: { locale?: LocaleContext | undefined; path?: Path } = {},
): Map<string, CompiledWhere> {
  const out = new Map<string, CompiledWhere>()
  let firstError: unknown
  for (const name of typeNames) {
    try {
      out.set(name, compileWhere(schema, name, form, opts))
    } catch (error) {
      if (!isVandraError(error)) throw error
      firstError ??= error
    }
  }
  if (out.size === 0 && firstError) throw firstError
  return out
}
