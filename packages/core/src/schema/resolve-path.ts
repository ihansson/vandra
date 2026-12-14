/**
 * Finding what a patch path points at: which field of the schema, and for
 * rich text whether it is the value or one block. Union members and custom
 * blocks on the way are told apart by the `_type` of the stored item.
 */
import type { Path, PathSegment } from '../errors.js'
import type { AnyField } from './fields.js'
import type { AnySchema } from './schema.js'
import type { AnyTypeDef } from './type.js'

type Obj = Record<string, unknown>
type Fields = Record<string, AnyField>

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const keyOf = (value: unknown): string | undefined =>
  isObj(value) && typeof value._key === 'string' ? value._key : undefined

function typeFields(schema: AnySchema, name: unknown): Fields | undefined {
  const types = schema.types as Record<string, AnyTypeDef>
  return typeof name === 'string' && Object.hasOwn(types, name) ? (types[name]!.fields as Fields) : undefined
}

function memberFields(members: Record<string, AnyField> | undefined, value: unknown): Fields | undefined {
  const tag = isObj(value) ? value._type : undefined
  return typeof tag === 'string' && members && Object.hasOwn(members, tag)
    ? ((members[tag]!.def.fields ?? {}) as Fields)
    : undefined
}

export type PathTarget =
  /** A rich text value: the field itself, or one locale of it. */
  | { at: 'richText'; field: AnyField; value: unknown }
  /** One block of a rich text value. */
  | { at: 'block'; field: AnyField; block: unknown }
  /** Any other field value. `whole` is true when a localised field's every locale is addressed. */
  | { at: 'value'; field: AnyField; whole: boolean }

/** What a patch path points at, read against `doc`. Undefined where the schema does not describe it. */
export function resolvePath(schema: AnySchema, doc: Obj, path: Path): PathTarget | undefined {
  let record: Fields | undefined = typeFields(schema, doc._type)
  let field: AnyField | undefined
  let block: { field: AnyField } | undefined
  let localePending = false
  let value: unknown = doc

  const step = (seg: PathSegment) => (isObj(value) && typeof seg === 'string' ? value[seg] : undefined)
  const item = (seg: PathSegment) =>
    Array.isArray(value) && typeof seg !== 'string' ? value.find((one) => keyOf(one) === seg._key) : undefined

  for (const seg of path) {
    if (block) {
      // Inside a block, only a custom block's own fields lead to more rich text.
      record = memberFields(block.field.def.blocks, value)
      block = undefined
      field = undefined
      if (!record) return undefined
    }
    if (record) {
      if (typeof seg !== 'string' || !Object.hasOwn(record, seg)) return undefined
      field = record[seg]!
      localePending = field.def.localized === true
      value = step(seg)
      record = undefined
      continue
    }
    if (!field) return undefined
    if (localePending) {
      if (typeof seg !== 'string') return undefined
      localePending = false
      value = step(seg)
      continue
    }
    const def = field.def
    switch (def.kind) {
      case 'object':
      case 'asset':
      case 'union': {
        const fields =
          def.kind === 'union' ? memberFields(def.members, value) : ((def.fields ?? {}) as Fields)
        if (!fields || typeof seg !== 'string' || !Object.hasOwn(fields, seg)) return undefined
        field = fields[seg]!
        localePending = field.def.localized === true
        value = step(seg)
        break
      }
      case 'array':
        if (typeof seg === 'string' || !def.of) return undefined
        value = item(seg)
        field = def.of
        break
      case 'richText':
        if (typeof seg === 'string') return undefined
        value = item(seg)
        block = { field }
        break
      default:
        return undefined
    }
  }
  if (block) return { at: 'block', field: block.field, block: value }
  if (!field) return undefined
  if (field.def.kind === 'richText' && !localePending) return { at: 'richText', field, value }
  return { at: 'value', field, whole: localePending }
}
