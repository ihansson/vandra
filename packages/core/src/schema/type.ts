import { TYPE_NAME_PATTERN } from '../document.js'
import { VandraError } from '../errors.js'
import { assertFieldNames, Field, type FieldsRecord } from './fields.js'

/** Studio presentation hints on a type. Plain data with no effect on types. */
export interface TypeStudioHints {
  /** Field shown as the title in lists and reference pickers. */
  title?: string
  groups?: Array<{ name: string; title?: string; fields: string[] }>
  orderBy?: { field: string; direction?: 'asc' | 'desc' }
  [hint: string]: unknown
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
  const def: { -readonly [K in keyof TypeDef]: TypeDef[K] } = {
    name: input.name,
    fields: input.fields,
    localized: (input.localized ?? false) as boolean,
    singleton: (input.singleton ?? false) as boolean,
  }
  if (input.description !== undefined) def.description = input.description
  if (input.studio !== undefined) def.studio = input.studio
  return Object.freeze(def) as TypeDef<N, F, L, S>
}
