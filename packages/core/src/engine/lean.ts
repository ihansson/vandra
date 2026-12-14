/**
 * The lean index (spec section 06, "The fallback query engine"). The index
 * keeps only what a query can filter, sort and join on: scalar fields,
 * references, locale and system fields. Rich text, blocks and other large
 * values are left out and read from the store when a query returns them, so
 * the index grows with the number of documents and not with their size.
 */
import { ASSET_TYPE, type StoredDocument } from '../document.js'
import type { AnyField, FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { isObj, type Obj, typeOf } from './util.js'

/**
 * Stands in the index for a value that was left out. A filter can only ask
 * whether such a field exists, and this answers that.
 */
export const LEFT_OUT: Readonly<Obj> = Object.freeze({ $leftOut: true })

const KEPT_KINDS = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])

/** Returns the value to index. Sets `state.cut` when it is not the stored value. */
type Project = (value: unknown, state: { cut: boolean }) => unknown

function leaveOut(_value: unknown, state: { cut: boolean }): unknown {
  state.cut = true
  return LEFT_OUT
}

const scalar: Project = (value, state) =>
  typeof value === 'object' && value !== null ? leaveOut(value, state) : value

const reference: Project = (value, state) => {
  if (!isObj(value) || typeof value._ref !== 'string') return leaveOut(value, state)
  return typeof value._key === 'string' ? { _key: value._key, _ref: value._ref } : { _ref: value._ref }
}

function fieldsProject(fields: Record<string, AnyField>, keep: readonly string[] = []): Project {
  const parts = Object.entries(fields).map(([name, field]) => [name, compile(field.def)] as const)
  return (value, state) => {
    if (!isObj(value)) return leaveOut(value, state)
    const out: Obj = {}
    for (const name of keep) if (value[name] !== undefined) out[name] = value[name]
    for (const [name, project] of parts)
      if (value[name] !== undefined) out[name] = project(value[name], state)
    return out
  }
}

function base(def: Readonly<FieldDef>): Project {
  if (KEPT_KINDS.has(def.kind)) return scalar
  switch (def.kind) {
    case 'reference':
      return reference
    case 'object':
      return fieldsProject(def.fields ?? {})
    case 'asset':
      // One use of an asset: the reference, its framing and the fields the schema adds.
      return fieldsProject(def.fields ?? {}, ['_ref', 'alt', 'crop', 'hotspot'])
    case 'array': {
      const item = def.of?.def
      if (!item || item.localized || !(KEPT_KINDS.has(item.kind) || item.kind === 'reference'))
        return leaveOut
      const project = base(item)
      return (value, state) =>
        Array.isArray(value) ? value.map((entry) => project(entry, state)) : leaveOut(value, state)
    }
    default:
      return leaveOut
  }
}

function compile(def: Readonly<FieldDef>): Project {
  const project = base(def)
  if (!def.localized) return project
  return (value, state) => {
    if (!isObj(value)) return leaveOut(value, state)
    const out: Obj = {}
    for (const [code, item] of Object.entries(value)) if (item !== undefined) out[code] = project(item, state)
    return out
  }
}

export interface Lean {
  doc: StoredDocument
  /** The top-level fields whose indexed value is not the stored one. Undefined when the document is whole. */
  cut: readonly string[] | undefined
}

/** Builds the function that reduces a stored document to what the index keeps. */
export function leanProjector(schema: AnySchema): (doc: StoredDocument) => Lean {
  const types = new Map<string, Array<readonly [string, Project]>>()
  const lists = new Map<string, readonly string[]>()
  const partsOf = (name: string) => {
    let parts = types.get(name)
    if (!parts) {
      const fields: Record<string, AnyField> = typeOf(schema, name)?.fields ?? {}
      parts = Object.entries(fields).map(
        ([field, { def }]) =>
          // The inline preview of an image is the one large value an asset document holds.
          [field, name === ASSET_TYPE && field === 'lqip' ? leaveOut : compile(def)] as const,
      )
      types.set(name, parts)
    }
    return parts
  }
  return (doc) => {
    const out: Obj = {}
    for (const key of Object.keys(doc))
      if (key.startsWith('_') && (typeof doc[key] !== 'object' || doc[key] === null)) out[key] = doc[key]
    let cut: string[] | undefined
    const state = { cut: false }
    for (const [name, project] of partsOf(doc._type)) {
      const value = doc[name]
      if (value === undefined) continue
      state.cut = false
      out[name] = project(value, state)
      if (!state.cut) continue
      cut ??= []
      cut.push(name)
    }
    if (!cut) return { doc: out as StoredDocument, cut: undefined }
    // Documents of one type mostly leave out the same fields, so the lists are shared.
    const key = cut.join('\n')
    let shared = lists.get(key)
    if (!shared) {
      shared = Object.freeze(cut)
      lists.set(key, shared)
    }
    return { doc: out as StoredDocument, cut: shared }
  }
}

/** A lean document with its left-out fields removed, for when the whole one cannot be read. */
export function withoutCut(doc: StoredDocument, cut: readonly string[]): StoredDocument {
  const out = { ...doc }
  for (const name of cut) delete out[name]
  return out
}
