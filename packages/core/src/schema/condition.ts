/**
 * Field conditions (spec section 04): when a field is hidden, read-only or
 * required. A condition is data, not a function, because the Studio reads the
 * manifest and never imports the schema. It is the query form's filter, read
 * against the values beside the field instead of against stored documents.
 */
import { isDate, isDatetime } from '../document.js'
import { VandraError } from '../errors.js'
import { WHERE_OPERATORS, type WhereOperator, type WhereOperators, type WhereScalar } from '../query/form.js'
import type { FieldDef, FieldsRecord } from './fields.js'

/** `$role`: one role the caller must have, or `in` (any of) and `nin` (none of). */
export type RoleCondition = string | { in?: string[]; nin?: string[] }

/**
 * A condition on the values beside a field.
 *
 * - A key names a sibling field: the document's fields for a top-level
 *   field, the enclosing object's or block's fields otherwise. Its value is
 *   a scalar (shorthand for `eq`), filter operators, or a nested condition
 *   on an object field's own fields.
 * - `$document` tests the document's top-level fields from anywhere.
 * - `$role` tests the caller's roles, as `system.permissions` reports them.
 * - `$and`, `$or` and `$not` combine, as in a query.
 *
 * There is no reference traversal: a reference, asset, rich text, union or
 * JSON field can only be tested with `exists`.
 */
export interface Condition {
  $and?: Condition[]
  $or?: Condition[]
  $not?: Condition
  $document?: Condition
  $role?: RoleCondition
  [field: string]: WhereScalar | WhereOperators | Condition | Condition[] | RoleCondition | undefined
}

/** What a condition is read against. */
export interface ConditionScope {
  /** The values beside the field. Undefined reads as an empty object. */
  values: Readonly<Record<string, unknown>> | undefined
  /** The document's top-level fields, for `$document`. Defaults to `values`. */
  document?: Readonly<Record<string, unknown>> | undefined
  /** The caller's roles. Left out, `$role` is tested against no roles. */
  roles?: readonly string[]
}

type Obj = Record<string, unknown>

function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const OPERATORS: ReadonlySet<string> = new Set(WHERE_OPERATORS)

/** An object whose keys are all operator names is operators. Anything else is a nested condition. */
function isOperators(value: Obj): boolean {
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every((key) => OPERATORS.has(key))
}

function comparable(value: unknown, against: unknown): boolean {
  return typeof value === typeof against && (typeof value === 'string' || typeof value === 'number')
}

/** One operator against one value. Mirrors the query engine, so `ne` holds for an absent field. */
function holds(op: string, wanted: unknown, value: unknown): boolean {
  switch (op as WhereOperator) {
    case 'exists':
      return (value !== undefined) === wanted
    case 'eq':
      return value === wanted
    case 'ne':
      return value !== wanted
    case 'in':
      return Array.isArray(wanted) && wanted.includes(value)
    case 'nin':
      return Array.isArray(wanted) && !wanted.includes(value)
    case 'contains':
      return typeof value === 'string'
        ? typeof wanted === 'string' && value.includes(wanted)
        : Array.isArray(value) && value.includes(wanted)
    case 'startsWith':
      return typeof value === 'string' && typeof wanted === 'string' && value.startsWith(wanted)
    case 'lt':
      return comparable(value, wanted) && (value as number) < (wanted as number)
    case 'lte':
      return comparable(value, wanted) && (value as number) <= (wanted as number)
    case 'gt':
      return comparable(value, wanted) && (value as number) > (wanted as number)
    case 'gte':
      return comparable(value, wanted) && (value as number) >= (wanted as number)
    default:
      return false
  }
}

function roleHolds(test: unknown, roles: readonly string[]): boolean {
  if (typeof test === 'string') return roles.includes(test)
  if (!isObj(test)) return false
  const any = Array.isArray(test.in) ? (test.in as string[]) : undefined
  const none = Array.isArray(test.nin) ? (test.nin as string[]) : undefined
  return (
    (any === undefined || any.some((role) => roles.includes(role))) &&
    (none === undefined || !none.some((role) => roles.includes(role)))
  )
}

function matches(condition: unknown, values: Obj, document: Obj, roles: readonly string[]): boolean {
  if (!isObj(condition)) return false
  for (const [key, test] of Object.entries(condition)) {
    if (test === undefined) continue
    let ok: boolean
    if (key === '$and')
      ok = Array.isArray(test) && test.every((part) => matches(part, values, document, roles))
    else if (key === '$or')
      ok = Array.isArray(test) && test.some((part) => matches(part, values, document, roles))
    else if (key === '$not') ok = !matches(test, values, document, roles)
    else if (key === '$document') ok = matches(test, document, document, roles)
    else if (key === '$role') ok = roleHolds(test, roles)
    else {
      const value = values[key]
      if (isObj(test))
        ok = isOperators(test)
          ? Object.entries(test).every(([op, wanted]) => wanted === undefined || holds(op, wanted, value))
          : isObj(value) && matches(test, value, document, roles)
      else ok = value === test
    }
    if (!ok) return false
  }
  return true
}

/**
 * Whether a condition holds. Pure and synchronous: the Studio calls it on
 * every keystroke, and validation calls it for `requiredWhen`. A condition
 * is assumed to have passed `defineType`'s checks.
 */
export function matchesCondition(condition: Condition, scope: ConditionScope): boolean {
  const values = (scope.values ?? {}) as Obj
  return matches(condition, values, (scope.document ?? values) as Obj, scope.roles ?? [])
}

// ---------------------------------------------------------------------------
// Checking, at defineType
// ---------------------------------------------------------------------------

const EQUALITY: WhereOperator[] = ['eq', 'ne', 'in', 'nin', 'exists']
const COMPARISON: WhereOperator[] = [...EQUALITY, 'lt', 'lte', 'gt', 'gte']

interface Allowed {
  ops: ReadonlySet<WhereOperator>
  label: string
  /** Checks one operand. Returns a message when it does not fit. */
  operand?: (value: unknown) => string | undefined
}

function scalarOperand(def: Readonly<FieldDef>): (value: unknown) => string | undefined {
  switch (def.kind) {
    case 'string':
      return (v) => (typeof v === 'string' ? undefined : 'a string')
    case 'number':
      return (v) => (typeof v === 'number' && Number.isFinite(v) ? undefined : 'a number')
    case 'boolean':
      return (v) => (typeof v === 'boolean' ? undefined : 'true or false')
    case 'datetime':
      return (v) =>
        isDatetime(v) ? undefined : 'a UTC datetime in the stored form, YYYY-MM-DDTHH:mm:ss.sssZ'
    case 'date':
      return (v) => (isDate(v) ? undefined : 'a date, YYYY-MM-DD')
    case 'enum':
      return (v) =>
        typeof v === 'string' && (def.values ?? []).includes(v)
          ? undefined
          : `one of: ${(def.values ?? []).join(', ')}`
    default:
      return () => 'nothing: this field can only be tested with "exists"'
  }
}

function allowedFor(def: Readonly<FieldDef>): Allowed {
  switch (def.kind) {
    case 'string':
      return {
        ops: new Set([...COMPARISON, 'contains', 'startsWith']),
        label: 'string',
        operand: scalarOperand(def),
      }
    case 'number':
    case 'datetime':
    case 'date':
      return { ops: new Set(COMPARISON), label: def.kind, operand: scalarOperand(def) }
    case 'boolean':
    case 'enum':
      return { ops: new Set(EQUALITY), label: def.kind, operand: scalarOperand(def) }
    case 'array': {
      const item = def.of?.def
      const scalar = item && ['string', 'number', 'boolean', 'datetime', 'date', 'enum'].includes(item.kind)
      return scalar
        ? { ops: new Set(['contains', 'exists']), label: 'list', operand: scalarOperand(item) }
        : { ops: new Set(['exists']), label: 'list' }
    }
    default:
      return { ops: new Set(['exists']), label: def.kind === 'richText' ? 'rich text' : def.kind }
  }
}

export interface ConditionCheck {
  /** Where the condition sits, for messages, such as `Type "page", field "linkUrl", hidden`. */
  where: string
  /** The fields beside the field the condition is on. */
  siblings: FieldsRecord
  /** The type's top-level fields, for `$document`. */
  document: FieldsRecord
  /** False for `requiredWhen`: validity must not depend on who asks. */
  roles: boolean
  /** False for a type's `hidden` hint, which may only test `$role`. */
  fields?: boolean
}

/** Throw `invalid_schema` when a condition names a field that is not there or tests it wrongly. */
export function checkCondition(condition: unknown, check: ConditionCheck): void {
  const fail = (message: string): never => {
    throw new VandraError('invalid_schema', `${check.where}: ${message}`)
  }
  const walk = (cond: unknown, fields: FieldsRecord, at: string): void => {
    if (!isObj(cond))
      fail(`${at ? `"${at}"` : 'the condition'} must be an object, such as { linkKind: 'external' }.`)
    const c = cond as Obj
    for (const [key, test] of Object.entries(c)) {
      if (test === undefined) continue
      const here = at ? `${at}.${key}` : key
      if (key === '$and' || key === '$or') {
        if (!Array.isArray(test) || test.length === 0) fail(`"${here}" takes a non-empty list of conditions.`)
        for (const [i, part] of (test as unknown[]).entries()) walk(part, fields, `${here}[${i}]`)
        continue
      }
      if (key === '$not') {
        walk(test, fields, here)
        continue
      }
      if (key === '$document') {
        if (check.fields === false) fail(`"${here}": this condition can only test "$role".`)
        walk(test, check.document, here)
        continue
      }
      if (key === '$role') {
        if (!check.roles)
          fail(
            `"${here}": a required condition cannot test roles, because validity must not depend on who asks.`,
          )
        const ok =
          (typeof test === 'string' && test.length > 0) ||
          (isObj(test) &&
            Object.keys(test).length > 0 &&
            Object.entries(test).every(
              ([op, list]) =>
                (op === 'in' || op === 'nin') &&
                Array.isArray(list) &&
                list.every((role) => typeof role === 'string'),
            ))
        if (!ok) fail(`"${here}" takes a role name, or { in: [...] } or { nin: [...] }.`)
        continue
      }
      if (key.startsWith('$'))
        fail(`"${here}" is not a condition keyword. Use $and, $or, $not, $document or $role.`)
      if (check.fields === false) fail(`"${here}": this condition can only test "$role".`)
      if (!Object.hasOwn(fields, key)) {
        const known = Object.keys(fields)
        fail(
          `the condition names "${here}", which is not a field beside it.${known.length ? ` The fields are: ${known.join(', ')}.` : ''}`,
        )
      }
      const def = fields[key]!.def
      if (def.localized)
        fail(
          `the condition tests "${here}", which is localised. A condition can only test fields with one value.`,
        )
      if (def.kind === 'object' && isObj(test) && !isOperators(test)) {
        walk(test, def.fields ?? {}, here)
        continue
      }
      const allowed = allowedFor(def)
      if (!isObj(test)) {
        if (!allowed.ops.has('eq'))
          fail(`"${here}" is a ${allowed.label} field and can only be tested with "exists".`)
        const wrong = allowed.operand?.(test)
        if (wrong) fail(`"${here}" expects ${wrong}, got ${JSON.stringify(test)}.`)
        continue
      }
      for (const [op, wanted] of Object.entries(test)) {
        if (wanted === undefined) continue
        if (!OPERATORS.has(op)) fail(`"${op}" in "${here}" is not an operator.`)
        if (!allowed.ops.has(op as WhereOperator))
          fail(`"${op}" cannot be used on "${here}", a ${allowed.label} field.`)
        if (op === 'exists') {
          if (typeof wanted !== 'boolean') fail(`"exists" in "${here}" takes true or false.`)
          continue
        }
        const operands = op === 'in' || op === 'nin' ? wanted : [wanted]
        if (!Array.isArray(operands)) fail(`"${op}" in "${here}" takes a list.`)
        for (const operand of operands as unknown[]) {
          const wrong =
            op === 'startsWith' || (op === 'contains' && def.kind === 'string')
              ? typeof operand === 'string'
                ? undefined
                : 'a string'
              : allowed.operand?.(operand)
          if (wrong) fail(`"${op}" in "${here}" expects ${wrong}, got ${JSON.stringify(operand)}.`)
        }
      }
    }
  }
  walk(condition, check.siblings, '')
}
