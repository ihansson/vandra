/**
 * Schema-guided passes over a stored document: finding every reference it
 * holds, wherever it occurs, and bringing incoming values to their stored
 * form (datetimes normalised, field defaults filled in on create and on
 * items a patch inserts).
 */
import { isDatetime, type StoredDocument, toDatetime } from '../document.js'
import { applyPatchSteps } from '../patch/index.js'
import type { PatchStep } from '../patch.js'
import type { AnyField, FieldsRecord } from '../schema/fields.js'
import { resolvePath } from '../schema/resolve-path.js'
import type { AnySchema } from '../schema/schema.js'
import type { AnyTypeDef } from '../schema/type.js'

type Obj = Record<string, unknown>

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A reference found inside a document. */
export interface FoundReference {
  id: string
  /** Declared `.weak()`: exempt from the publish and delete checks. */
  weak: boolean
  /** Held by an asset field. */
  asset: boolean
}

interface Pass {
  schema: AnySchema
  /** Fill in field defaults for absent fields. */
  defaults: boolean
  refs: FoundReference[]
}

function defaultValue(field: AnyField): unknown {
  const def = field.def
  const value = typeof def.default === 'function' ? (def.default as () => unknown)() : def.default
  if (value instanceof Date) return def.kind === 'date' ? value.toISOString().slice(0, 10) : toDatetime(value)
  return value === undefined ? undefined : structuredClone(value)
}

function fields(pass: Pass, record: FieldsRecord | undefined, value: Obj): Obj {
  if (!record) return value
  const out: Obj = { ...value }
  for (const [name, field] of Object.entries(record as Record<string, AnyField>)) {
    let item = Object.hasOwn(value, name) ? value[name] : undefined
    const def = field.def
    if (item === undefined && pass.defaults && def.default !== undefined) {
      const made = defaultValue(field)
      const locale = pass.schema.defaultLocale as string | undefined
      item = def.localized && made !== undefined && locale !== undefined ? { [locale]: made } : made
    }
    if (item === undefined) continue
    if (def.localized && isObj(item)) {
      const map: Obj = {}
      for (const [locale, one] of Object.entries(item)) map[locale] = single(pass, field, one)
      out[name] = map
    } else out[name] = single(pass, field, item)
  }
  return out
}

function member(pass: Pass, members: Record<string, AnyField> | undefined, value: Obj): Obj {
  const tag = value._type
  const found = typeof tag === 'string' && members && Object.hasOwn(members, tag) ? members[tag] : undefined
  return found ? fields(pass, found.def.fields, value) : value
}

function richText(pass: Pass, field: AnyField, blocks: unknown[]): unknown[] {
  const def = field.def
  return blocks.map((block) => {
    if (!isObj(block)) return block
    if (block._type !== 'block') return member(pass, def.blocks, block)
    const out: Obj = { ...block }
    if (Array.isArray(block.markDefs))
      out.markDefs = block.markDefs.map((mark) => (isObj(mark) ? member(pass, def.annotations, mark) : mark))
    if (Array.isArray(block.children))
      out.children = block.children.map((child) =>
        isObj(child) && child._type !== 'span' ? member(pass, def.blocks, child) : child,
      )
    return out
  })
}

function single(pass: Pass, field: AnyField, value: unknown): unknown {
  const def = field.def
  switch (def.kind) {
    case 'datetime':
      if (typeof value === 'string' && !isDatetime(value) && !Number.isNaN(Date.parse(value)))
        return toDatetime(value)
      return value
    case 'reference':
      if (isObj(value) && typeof value._ref === 'string')
        pass.refs.push({ id: value._ref, weak: def.weak, asset: false })
      return value
    case 'asset':
      if (!isObj(value)) return value
      if (typeof value._ref === 'string') pass.refs.push({ id: value._ref, weak: false, asset: true })
      return fields(pass, def.fields, value)
    case 'object':
      return isObj(value) ? fields(pass, def.fields, value) : value
    case 'union':
      return isObj(value) ? member(pass, def.members, value) : value
    case 'array':
      return Array.isArray(value) && def.of ? value.map((item) => single(pass, def.of!, item)) : value
    case 'richText':
      return Array.isArray(value) ? richText(pass, field, value) : value
    default:
      return value
  }
}

function typeOf(schema: AnySchema, name: unknown): AnyTypeDef | undefined {
  const types = schema.types as Record<string, AnyTypeDef>
  return typeof name === 'string' && Object.hasOwn(types, name) ? types[name] : undefined
}

/**
 * Every reference a document holds: in reference and asset fields at any
 * depth, in union members, and in rich text custom blocks and annotations.
 * A document of a type the schema does not know holds none.
 */
export function collectReferences(schema: AnySchema, doc: StoredDocument): FoundReference[] {
  const type = typeOf(schema, doc._type)
  if (!type) return []
  const pass: Pass = { schema, defaults: false, refs: [] }
  fields(pass, type.fields, doc)
  return pass.refs
}

/**
 * A document in its stored form: datetimes written as UTC ISO strings and,
 * with `defaults`, absent fields that declare a default filled in. Values the
 * schema does not describe are left for validation to report.
 */
export function toStoredForm<D extends StoredDocument>(
  schema: AnySchema,
  doc: D,
  options: { defaults?: boolean } = {},
): D {
  const type = typeOf(schema, doc._type)
  if (!type) return doc
  return fields({ schema, defaults: options.defaults ?? false, refs: [] }, type.fields, doc) as D
}

/** The value a patch path points at, by field name and `_key`. */
function valueAt(doc: unknown, path: readonly unknown[]): unknown {
  let at: unknown = doc
  for (const seg of path) {
    if (typeof seg === 'string') at = isObj(at) ? at[seg] : undefined
    else if (isObj(seg) && Array.isArray(at)) at = at.find((item) => isObj(item) && item._key === seg._key)
    else return undefined
  }
  return at
}

/**
 * `filled` with every value the defaults added (one `given` does not have)
 * taken from `stored` where it has one, at any depth. Values the writer gave
 * are left as given, so an insert that differs from the stored item still
 * shows as different.
 */
function withDefaultsOf(given: unknown, filled: unknown, stored: unknown): unknown {
  if (Array.isArray(filled)) {
    if (!Array.isArray(given) || !Array.isArray(stored)) return filled
    return filled.map((item, at) => {
      const key = isObj(item) ? item._key : undefined
      const old = key === undefined ? stored[at] : stored.find((one) => isObj(one) && one._key === key)
      return withDefaultsOf(given[at], item, old)
    })
  }
  if (!isObj(filled) || !isObj(given) || !isObj(stored)) return filled
  const out: Obj = {}
  for (const [name, value] of Object.entries(filled)) {
    if (!Object.hasOwn(given, name)) out[name] = Object.hasOwn(stored, name) ? stored[name] : value
    else out[name] = withDefaultsOf(given[name], value, stored[name])
  }
  return out
}

/**
 * The steps of a patch with field defaults filled in on every item an
 * `insert` adds: a block of a union list, an object in a list, or a custom
 * block in rich text. Defaults apply at any depth inside the item, as they do
 * on create, so an item gets the same values whoever inserts it.
 */
export function insertDefaults(
  schema: AnySchema,
  doc: StoredDocument,
  steps: readonly PatchStep[],
): PatchStep[] {
  const isInsert = (step: unknown): step is { insert: { path: unknown[]; value: Obj } } =>
    isObj(step) && isObj(step.insert) && Array.isArray(step.insert.path) && isObj(step.insert.value)
  if (!steps.some(isInsert)) return steps as PatchStep[]

  const pass: Pass = { schema, defaults: true, refs: [] }
  // Each step is read against the result of the ones before it, as applyPatch does.
  let working: StoredDocument | undefined = doc
  return steps.map((step) => {
    let next: PatchStep = step
    if (working && isInsert(step)) {
      const { path, value } = step.insert
      const target = resolvePath(schema, working, path as never)
      let filled: unknown = value
      if (target?.at === 'richText') {
        if (value._type !== 'block') filled = member(pass, target.field.def.blocks, value)
      } else if (target?.at === 'value' && !target.whole && target.field.def.kind === 'array') {
        const of = target.field.def.of
        if (of) filled = single(pass, of, value)
      }
      // A resent insert finds its item already there. A function default would
      // give another value this time (a new timestamp, say) and make the two
      // unequal, so what was filled in the first time is what is filled in now.
      const list = filled !== value && typeof value._key === 'string' ? valueAt(working, path) : undefined
      const there = Array.isArray(list)
        ? list.find((item) => isObj(item) && item._key === value._key)
        : undefined
      if (isObj(there)) filled = withDefaultsOf(value, filled, there)
      if (filled !== value) next = { insert: { ...step.insert, value: filled } } as PatchStep
    }
    if (working) {
      try {
        working = applyPatchSteps(working, [next])
      } catch {
        // A step that cannot apply is for applyPatch to report. Nothing after it is filled in.
        working = undefined
      }
    }
    return next
  })
}
