import { ASSET_TYPE, type AssetTypeName, LOCALE_PATTERN, singletonId } from '../document.js'
import { VandraError } from '../errors.js'
import { type AnyField, assertFieldNames, type Field, type FieldsRecord, f } from './fields.js'
import { type SchemaManifest, typeManifest } from './manifest.js'
import type { AnyTypeDef, TypeDef } from './type.js'

/** The built-in fields of an asset document (spec section 03). */
export const assetCoreFields = {
  filename: f.string().required(),
  mimeType: f.string().required(),
  size: f.number().required(),
  hash: f.string().required(),
  width: f.number(),
  height: f.number(),
  lqip: f.string(),
  alt: f.string(),
}
export type AssetCoreFields = typeof assetCoreFields

/**
 * The schema half of a plugin: document types and nothing that needs a server.
 * Field types are plain functions made with `defineFieldType` and need no
 * registration. Every type a plugin owns starts with its prefix.
 */
export interface SchemaPlugin<T extends readonly AnyTypeDef[] = readonly AnyTypeDef[]> {
  readonly name: string
  readonly prefix: string
  readonly types: T
}

export function defineSchemaPlugin<const T extends readonly AnyTypeDef[] = []>(plugin: {
  name: string
  /** The one prefix this plugin reserves for its types and operations. */
  prefix: string
  types?: T
}): SchemaPlugin<T> {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(plugin.prefix))
    throw new VandraError(
      'invalid_schema',
      `Plugin "${plugin.name}": prefix "${plugin.prefix}" must be letters and digits.`,
    )
  if (plugin.prefix === 'vandra')
    throw new VandraError('invalid_schema', `Plugin "${plugin.name}": the prefix "vandra" belongs to core.`)
  const types = (plugin.types ?? []) as unknown as T
  for (const type of types)
    if (!type.name.startsWith(`${plugin.prefix}.`))
      throw new VandraError(
        'invalid_schema',
        `Plugin "${plugin.name}": type "${type.name}" must start with the plugin's prefix "${plugin.prefix}.".`,
      )
  return Object.freeze({ name: plugin.name, prefix: plugin.prefix, types })
}

/** A section of the Studio's type list. A type belongs to at most one group. */
export interface StudioTypeGroup {
  /** Letters and digits, unique within the schema. */
  name: string
  /** Plain text. The Studio's string catalogue can translate it under `schema.typeGroups.<name>.title`. */
  title?: string
  /** Type names, in the order the list shows them. Ungrouped types follow, in schema order. */
  types: string[]
  /** Start the section collapsed. */
  collapsed?: boolean
}

/**
 * Schema-wide Studio hints (spec section 04). Plain data, ignored by
 * everything except the Studio. They sit on the schema rather than on a type
 * so that plugin types can be placed too.
 */
export interface SchemaStudioHints {
  typeGroups?: StudioTypeGroup[]
}

type TypesRecord<D extends AnyTypeDef> = { [T in D as T['name']]: T }

type PluginTypes<P extends readonly SchemaPlugin<any>[]> = P[number]['types'][number]

/**
 * A schema. `Types` maps each type name to its definition, which is what lets
 * `Doc<Schema, 'post'>` compute one type without touching the others.
 */
export interface Schema<
  Types extends { [name: string]: AnyTypeDef } = { [name: string]: AnyTypeDef },
  L extends string = string,
  AF extends FieldsRecord = FieldsRecord,
> {
  readonly types: Types
  readonly locales: readonly L[]
  /** Undefined only when the schema declares no locales. */
  readonly defaultLocale: L | undefined
  /** Extra fields on every asset document. */
  readonly assetFields: AF
  readonly plugins: readonly SchemaPlugin[]
  /** Schema-wide Studio hints, when given. */
  readonly studio?: SchemaStudioHints
  /** The serialisable manifest. */
  toJSON(): SchemaManifest
  /** Type-level only. */
  readonly '~locale': L
}

export type AnySchema = Schema<any, any, any>

export interface SchemaInput<
  T extends readonly AnyTypeDef[],
  L extends string,
  AF extends FieldsRecord,
  P extends readonly SchemaPlugin<any>[],
> {
  types: T
  /** The project's locales. Needed as soon as anything is localised. */
  locales?: readonly L[]
  /** Defaults to the first locale. The only locale guaranteed to be complete. */
  defaultLocale?: NoInfer<L>
  /** Extra fields on every asset, such as `credit`. */
  assetFields?: AF
  /** The schema halves of plugins. */
  plugins?: P
  /** Studio presentation hints for the whole schema, such as type groups. */
  studio?: SchemaStudioHints
}

export type SchemaFrom<
  T extends readonly AnyTypeDef[],
  L extends string,
  AF extends FieldsRecord,
  P extends readonly SchemaPlugin<any>[],
> = Schema<
  TypesRecord<T[number] | PluginTypes<P>> & {
    readonly [ASSET_TYPE]: TypeDef<AssetTypeName, AssetCoreFields & AF, false, false>
  },
  L,
  AF
>

function invalid(message: string): never {
  throw new VandraError('invalid_schema', message)
}

function checkSchemaStudio(hints: SchemaStudioHints, types: Record<string, AnyTypeDef>): SchemaStudioHints {
  const fail = (message: string): never => invalid(`defineSchema: studio.${message}`)
  if (typeof hints !== 'object' || hints === null || Array.isArray(hints)) fail('hints must be an object.')
  const out: SchemaStudioHints = { ...hints }
  if (hints.typeGroups !== undefined) {
    if (!Array.isArray(hints.typeGroups)) fail('typeGroups must be a list.')
    const names = new Set<string>()
    const grouped = new Map<string, string>()
    for (const group of hints.typeGroups) {
      if (typeof group?.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(group.name))
        fail(`typeGroups: "${String(group?.name)}" is not a valid group name. Use letters and digits.`)
      if (names.has(group.name)) fail(`typeGroups: the group "${group.name}" is listed twice.`)
      names.add(group.name)
      if (group.title !== undefined && typeof group.title !== 'string')
        fail(`typeGroups: the title of "${group.name}" must be a string.`)
      if (group.collapsed !== undefined && typeof group.collapsed !== 'boolean')
        fail(`typeGroups: "collapsed" on the group "${group.name}" must be true or false.`)
      if (!Array.isArray(group.types)) fail(`typeGroups: the group "${group.name}" needs a list of types.`)
      for (const type of group.types) {
        if (typeof type !== 'string' || !Object.hasOwn(types, type))
          fail(
            `typeGroups: the group "${group.name}" names "${String(type)}", which is not a type in the schema.`,
          )
        const other = grouped.get(type)
        if (other) fail(`typeGroups: the type "${type}" is in both "${other}" and "${group.name}".`)
        grouped.set(type, group.name)
      }
    }
    out.typeGroups = hints.typeGroups.map((group) => ({ ...group, types: [...group.types] }))
  }
  return out
}

/** Visit every field of a record, at any depth. */
export function walkFields(
  fields: Record<string, AnyField>,
  visit: (field: AnyField, path: string[]) => void,
  path: string[] = [],
): void {
  for (const [name, field] of Object.entries(fields)) {
    const here = [...path, name]
    visit(field, here)
    walkField(field, visit, here)
  }
}

function walkField(field: AnyField, visit: (field: AnyField, path: string[]) => void, path: string[]): void {
  const def = field.def
  if (def.kind === 'array' && def.of) {
    visit(def.of, [...path, '[]'])
    walkField(def.of, visit, [...path, '[]'])
    return
  }
  if (def.fields) walkFields(def.fields, visit, path)
  for (const group of [def.members, def.blocks, def.annotations]) {
    if (!group) continue
    for (const [tag, member] of Object.entries(group))
      walkFields(member.def.fields ?? {}, visit, [...path, `<${tag}>`])
  }
}

/**
 * Build the schema. Resolves reference targets by name against the full type
 * list, so a reference to a type that does not exist is rejected here.
 */
export function defineSchema<
  const T extends readonly AnyTypeDef[],
  const L extends string = never,
  const AF extends FieldsRecord = {},
  const P extends readonly SchemaPlugin<any>[] = [],
>(input: SchemaInput<T, L, AF, P>): SchemaFrom<T, L, AF, P> {
  const locales = [...(input.locales ?? [])] as L[]
  for (const locale of locales)
    if (!LOCALE_PATTERN.test(locale)) invalid(`"${locale}" is not a valid locale code.`)
  if (new Set(locales.map((l) => l.toLowerCase())).size !== locales.length) invalid('Locales must be unique.')
  const defaultLocale = (input.defaultLocale ?? locales[0]) as L | undefined
  if (defaultLocale !== undefined && !locales.includes(defaultLocale))
    invalid(`defaultLocale "${defaultLocale}" is not one of the locales.`)

  const plugins = [...(input.plugins ?? [])] as SchemaPlugin[]
  const prefixes = new Map<string, string>()
  for (const plugin of plugins) {
    const other = prefixes.get(plugin.prefix)
    if (other) invalid(`Plugins "${other}" and "${plugin.name}" both reserve the prefix "${plugin.prefix}".`)
    prefixes.set(plugin.prefix, plugin.name)
  }

  const assetFields = (input.assetFields ?? {}) as AF
  assertFieldNames(Object.keys(assetFields), 'assetFields')
  for (const name of Object.keys(assetFields))
    if (name in assetCoreFields) invalid(`assetFields: "${name}" is a built-in asset field.`)

  const types: Record<string, AnyTypeDef> = {}
  const owners = new Map<string, string>()
  const seen = new Map<string, string>()
  const add = (type: AnyTypeDef, plugin?: SchemaPlugin) => {
    const lower = type.name.toLowerCase()
    const clash = seen.get(lower)
    if (clash === type.name) invalid(`Type "${type.name}" is defined twice.`)
    if (clash)
      invalid(`Types "${clash}" and "${type.name}" differ only by case, which collides on some file systems.`)
    seen.set(lower, type.name)
    if (!plugin) {
      const prefix = type.name.split('.')[0]!
      if (type.name.includes('.') && prefix === 'vandra')
        invalid(`Type "${type.name}": names beginning with "vandra." belong to core.`)
      if (type.name.includes('.') && prefixes.has(prefix))
        invalid(
          `Type "${type.name}": the prefix "${prefix}." is reserved by the plugin "${prefixes.get(prefix)}".`,
        )
    } else {
      owners.set(type.name, plugin.name)
    }
    types[type.name] = type
  }
  for (const type of input.types) add(type)
  for (const plugin of plugins) for (const type of plugin.types) add(type, plugin)
  types[ASSET_TYPE] = Object.freeze({
    name: ASSET_TYPE,
    description: 'A file in the asset store. Created by uploading.',
    fields: { ...assetCoreFields, ...assetFields },
    localized: false,
    singleton: false,
  })

  // Checks that need the whole type list.
  const singletonIds = new Map<string, string>()
  for (const type of Object.values(types)) {
    const where = `Type "${type.name}"`
    if (type.localized && locales.length === 0)
      invalid(`${where} is localised, but the schema declares no locales. Add "locales" to defineSchema.`)
    if (type.singleton) {
      for (const id of type.localized
        ? locales.map((l) => singletonId(type.name, l))
        : [singletonId(type.name)]) {
        const other = singletonIds.get(id)
        if (other) invalid(`Singletons "${other}" and "${type.name}" would share the document id "${id}".`)
        singletonIds.set(id, type.name)
      }
    }
    walkFields(type.fields, (field: Field<any, any, any, any, any>, path) => {
      const at = `${where}, field "${path.join('.')}"`
      if (field.def.localized && locales.length === 0)
        invalid(`${at} is localised, but the schema declares no locales. Add "locales" to defineSchema.`)
      if (field.def.localized && path.length > 1 && type.localized)
        invalid(`${at} is localised, but the type is already localised per document.`)
      if (field.def.kind === 'reference')
        for (const target of field.def.to ?? [])
          if (!(target in types))
            invalid(`${at} references the type "${target}", which is not in the schema.`)
      if (field.def.unique) {
        if (path.length > 1) invalid(`${at}: unique() is only supported on top-level fields.`)
        for (const scope of field.def.unique.scope ?? [])
          if (!(scope in type.fields))
            invalid(`${at}: the unique scope names "${scope}", which is not a field of the type.`)
      }
    })
  }

  const studio = input.studio === undefined ? undefined : checkSchemaStudio(input.studio, types)

  const manifest = (): SchemaManifest => {
    const out: SchemaManifest = {
      manifestVersion: 1,
      locales: [...locales],
      types: Object.values(types).map((type) => typeManifest(type, owners.get(type.name))),
      plugins: plugins.map((plugin) => ({ name: plugin.name, prefix: plugin.prefix })),
    }
    if (defaultLocale !== undefined) out.defaultLocale = defaultLocale
    if (studio) out.studio = studio
    return out
  }

  return Object.freeze({
    types: Object.freeze(types),
    locales: Object.freeze(locales),
    defaultLocale,
    assetFields,
    plugins: Object.freeze(plugins),
    ...(studio ? { studio } : {}),
    toJSON: manifest,
  }) as unknown as SchemaFrom<T, L, AF, P>
}
