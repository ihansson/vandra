/**
 * GraphQL arguments to the JSON query form. Filters keep their shape, with
 * `_and`, `_or` and `_not` renamed to `$and`, `$or` and `$not` (GraphQL names
 * cannot start with `$`) and nulls left out, since GraphQL lets a caller send
 * `null` for any optional input.
 */
import type { OrderByForm, WhereForm } from '@vandracms/core'

const COMBINATORS: Record<string, string> = { _and: '$and', _or: '$or', _not: '$not' }

function convert(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== null).map(convert)
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (inner === null || inner === undefined) continue
    out[COMBINATORS[key] ?? key] = convert(inner)
  }
  return out
}

export function toWhere(value: unknown): WhereForm | undefined {
  if (value === null || value === undefined) return undefined
  const where = convert(value) as WhereForm
  return Object.keys(where).length > 0 ? where : undefined
}

export function toOrderBy(value: unknown): OrderByForm[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  return value
    .filter((entry): entry is { field: string; direction?: 'asc' | 'desc' | null } => entry !== null)
    .map((entry) => ({ field: entry.field, direction: entry.direction ?? 'asc' }))
}
