import { TYPE_NAME_PATTERN } from '../document.js'
import { VandraError } from '../errors.js'
import { type Condition, checkCondition } from './condition.js'
import { type AnyField, assertFieldNames, Field, type FieldsRecord } from './fields.js'

/** A sort key in a Studio hint: a top-level field, or `_createdAt` or `_updatedAt`. */
export interface StudioSort {
  field: string
  direction?: 'asc' | 'desc'
}

/** A tab or section of the form. A field belongs to at most one group. */
export interface StudioFieldGroup {
  /** Letters and digits, unique within the type. */
  name: string
  title?: string
  /** Top-level field names, in the order the form shows them. */
  fields: string[]
  description?: string
  /** Start the section collapsed. The editor can open and close it; the Studio remembers that per browser. */
  collapsed?: boolean
}

/** A column of the document list. */
export interface StudioColumn {
  /** A top-level field, a path into an object field (`seo.title`), or `_updatedAt`, `_createdAt`, `_status`, `_locale`. */
  field: string
  title?: string
  /** A width hint in characters. */
  width?: number
}

/** A named sort order the document list offers. */
export interface StudioOrdering {
  /** Letters and digits, unique within the type. */
  name: string
  title?: string
  by: StudioSort[]
}

/**
 * Studio presentation hints on a type (spec section 04). Plain data with no
 * effect on types, ignored by everything except the Studio. `defineType`
 * checks that every field they name exists. Other keys are kept as given,
 * for Studio plugins.
 */
export interface TypeStudioHints {
  /** Field shown as the title in lists and reference pickers. */
  title?: string
  /** Field shown under the title in lists, such as an excerpt or a date. */
  subtitle?: string
  /** Form groups. Fields in no group are shown after the groups. */
  groups?: StudioFieldGroup[]
  /** Document list columns, in order. A string is a column for that field. `defineType` turns each into an object. */
  columns?: Array<string | StudioColumn>
  /** The default order of the document list. */
  orderBy?: StudioSort
  /** Other orders the document list offers. */
  orderings?: StudioOrdering[]
  /**
   * Leave the type out of the Studio's type list and "Go to": `true`, or a
   * condition on `$role` only, such as `{ $role: { nin: ['admin'] } }`. Its
   * documents still open from references, search and plugin screens. A
   * presentation hint, not an access rule.
   */
  hidden?: true | Condition
  [hint: string]: unknown
}

const HINT_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*$/
const SORT_SYSTEM_FIELDS = ['_createdAt', '_updatedAt']
const COLUMN_SYSTEM_FIELDS = ['_id', '_createdAt', '_updatedAt', '_updatedBy', '_status', '_locale']

/** Check the hints against the type's fields, and return them with every column as an object. */
function checkStudioHints(where: string, hints: TypeStudioHints, fields: FieldsRecord): TypeStudioHints {
  const fail = (message: string): never => {
    throw new VandraError('invalid_schema', `${where}: studio.${message}`)
  }
  if (typeof hints !== 'object' || hints === null || Array.isArray(hints)) fail('hints must be an object.')
  const isField = (name: unknown) => typeof name === 'string' && Object.hasOwn(fields, name)
  const sort = (at: string, value: StudioSort | undefined) => {
    if (typeof value !== 'object' || value === null) return fail(`${at} must be { field, direction? }.`)
    if (!isField(value.field) && !SORT_SYSTEM_FIELDS.includes(value.field))
      fail(`${at} sorts by "${String(value.field)}", which is not a field of the type.`)
    if (value.direction !== undefined && value.direction !== 'asc' && value.direction !== 'desc')
      fail(`${at}.direction must be "asc" or "desc".`)
  }
  for (const key of ['title', 'subtitle'] as const)
    if (hints[key] !== undefined && !isField(hints[key]))
      fail(`${key} names "${String(hints[key])}", which is not a field of the type.`)

  const out: TypeStudioHints = { ...hints }
  if (hints.groups !== undefined) {
    if (!Array.isArray(hints.groups)) fail('groups must be a list.')
    const names = new Set<string>()
    const grouped = new Map<string, string>()
    for (const group of hints.groups) {
      if (typeof group?.name !== 'string' || !HINT_NAME_PATTERN.test(group.name))
        fail(`groups: "${String(group?.name)}" is not a valid group name. Use letters and digits.`)
      if (names.has(group.name)) fail(`groups: the group "${group.name}" is listed twice.`)
      names.add(group.name)
      if (group.collapsed !== undefined && typeof group.collapsed !== 'boolean')
        fail(`groups: "collapsed" on the group "${group.name}" must be true or false.`)
      if (!Array.isArray(group.fields)) fail(`groups: the group "${group.name}" needs a list of fields.`)
      for (const field of group.fields) {
        if (!isField(field))
          fail(
            `groups: the group "${group.name}" names "${String(field)}", which is not a field of the type.`,
          )
        const other = grouped.get(field)
        if (other) fail(`groups: the field "${field}" is in both "${other}" and "${group.name}".`)
        grouped.set(field, group.name)
      }
    }
    out.groups = hints.groups.map((group) => ({ ...group, fields: [...group.fields] }))
  }
  if (hints.columns !== undefined) {
    if (!Array.isArray(hints.columns)) fail('columns must be a list.')
    out.columns = hints.columns.map((entry) => {
      const column: StudioColumn = typeof entry === 'string' ? { field: entry } : { ...entry }
      const [head, ...rest] = typeof column.field === 'string' ? column.field.split('.') : []
      const ok =
        head !== undefined &&
        (COLUMN_SYSTEM_FIELDS.includes(column.field) ||
          (isField(head) &&
            (rest.length === 0 ||
              (fields[head]!.def.kind === 'object' && rest.every((part) => part.length > 0)))))
      if (!ok) fail(`columns: "${String(column.field)}" is not a field of the type.`)
      if (column.width !== undefined && !(Number.isInteger(column.width) && column.width > 0))
        fail(`columns: the width of "${column.field}" must be a whole number above 0.`)
      return column
    })
  }
  if (hints.hidden !== undefined && hints.hidden !== true)
    checkCondition(hints.hidden, {
      where: `${where}: studio.hidden`,
      siblings: {},
      document: {},
      roles: true,
      fields: false,
    })
  if (hints.orderBy !== undefined) sort('orderBy', hints.orderBy)
  if (hints.orderings !== undefined) {
    if (!Array.isArray(hints.orderings)) fail('orderings must be a list.')
    const names = new Set<string>()
    for (const ordering of hints.orderings) {
      if (typeof ordering?.name !== 'string' || !HINT_NAME_PATTERN.test(ordering.name))
        fail(`orderings: "${String(ordering?.name)}" is not a valid ordering name. Use letters and digits.`)
      if (names.has(ordering.name)) fail(`orderings: the ordering "${ordering.name}" is listed twice.`)
      names.add(ordering.name)
      if (!Array.isArray(ordering.by) || ordering.by.length === 0)
        fail(`orderings: the ordering "${ordering.name}" needs at least one sort key in "by".`)
      for (const [at, key] of ordering.by.entries()) sort(`orderings.${ordering.name}.by[${at}]`, key)
    }
  }
  return out
}

/**
 * Check the conditions on every field, at any depth, against the fields
 * beside it, and refuse `required()` on a field that can be hidden.
 */
function checkFieldConditions(where: string, fields: FieldsRecord, document: FieldsRecord, path = ''): void {
  for (const [name, field] of Object.entries(fields)) {
    const at = `${where}, field "${path}${name}"`
    checkField(at, field, fields, document, `${path}${name}`)
  }
}

function checkField(
  at: string,
  field: AnyField,
  siblings: FieldsRecord,
  document: FieldsRecord,
  path: string,
) {
  const def = field.def
  const studio = def.studio ?? {}
  for (const hint of ['hidden', 'readOnly'] as const) {
    const when = studio[hint]
    if (when === undefined || when === true || when === false) continue
    checkCondition(when, { where: `${at}, ${hint}`, siblings, document, roles: true })
  }
  if (def.requiredWhen !== undefined) {
    if (def.required)
      throw new VandraError(
        'invalid_schema',
        `${at}: required() and requiredWhen() together. Use one: requiredWhen() for a field that is only sometimes required.`,
      )
    checkCondition(def.requiredWhen, { where: `${at}, requiredWhen`, siblings, document, roles: false })
  }
  if (def.required && studio.hidden !== undefined && studio.hidden !== false)
    throw new VandraError(
      'invalid_schema',
      `${at}: a required() field cannot be hidden, because a hidden field cannot be filled in. Use requiredWhen() with the opposite of the hidden condition.`,
    )
  const inner = (record: FieldsRecord | undefined, prefix: string) => {
    if (record) checkFieldConditions(at.slice(0, at.indexOf(', field ')), record, document, prefix)
  }
  if (def.kind === 'array' && def.of) {
    checkField(`${at}[]`, def.of, siblings, document, `${path}[]`)
    return
  }
  if (def.kind === 'object' || def.kind === 'asset') inner(def.fields, `${path}.`)
  for (const group of [def.members, def.blocks, def.annotations])
    for (const [tag, member] of Object.entries(group ?? {})) inner(member.def.fields, `${path}<${tag}>.`)
}

export interface TypeDef<
  N extends string = string,
  F extends FieldsRecord = FieldsRecord,
  L extends boolean = boolean,
  S extends boolean = boolean,
> {
  readonly name: N
  readonly fields: F
  /** Document-level localisation: one document per locale. */
  readonly localized: L
  /** Exactly one document (one per locale when also localised). */
  readonly singleton: S
  readonly description?: string
  readonly studio?: TypeStudioHints
}

export type AnyTypeDef = TypeDef<string, any, boolean, boolean>

export interface TypeInput<N extends string, F extends FieldsRecord, L extends boolean, S extends boolean> {
  name: N
  /** Help text in the Studio and tool documentation for agents. */
  description?: string
  fields: F
  localized?: L
  singleton?: S
  studio?: TypeStudioHints
}

/**
 * Define a document type. The `const` type parameters keep the type name, enum
 * values and union tags literal instead of widening to `string`.
 */
export function defineType<
  const N extends string,
  const F extends FieldsRecord,
  const L extends boolean = false,
  const S extends boolean = false,
>(input: TypeInput<N, F, L, S>): TypeDef<N, F, L, S> {
  const where = `Type "${input.name}"`
  if (typeof input.name !== 'string' || !TYPE_NAME_PATTERN.test(input.name))
    throw new VandraError(
      'invalid_schema',
      `${where}: not a valid type name. Use dot-separated segments of letters and digits, each starting with a letter.`,
    )
  if (!input.fields || typeof input.fields !== 'object')
    throw new VandraError('invalid_schema', `${where}: "fields" is required.`)
  assertFieldNames(Object.keys(input.fields), where)
  for (const [name, field] of Object.entries(input.fields)) {
    if (!(field instanceof Field))
      throw new VandraError(
        'invalid_schema',
        `${where}: field "${name}" must be built with f, for example f.string().`,
      )
    if (input.localized && field.def.localized)
      throw new VandraError(
        'invalid_schema',
        `${where}: field "${name}" is localised, but the type is already localised per document. Use one or the other.`,
      )
  }
  checkFieldConditions(where, input.fields, input.fields)
  const def: { -readonly [K in keyof TypeDef]: TypeDef[K] } = {
    name: input.name,
    fields: input.fields,
    localized: (input.localized ?? false) as boolean,
    singleton: (input.singleton ?? false) as boolean,
  }
  if (input.description !== undefined) def.description = input.description
  if (input.studio !== undefined) def.studio = checkStudioHints(where, input.studio, input.fields)
  return Object.freeze(def) as TypeDef<N, F, L, S>
}
