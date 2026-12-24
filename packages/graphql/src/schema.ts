/**
 * The GraphQL schema Vandra generates from a schema manifest (spec section 05,
 * "GraphQL"). It is read-only: every type has a field to read one document
 * and a field to list them, singletons have one field, and references,
 * unions, assets and reverse references become GraphQL fields that the
 * resolvers answer through the JSON query form.
 *
 * The schema holds no core instance. Resolvers find the core and the actor in
 * the context value (`GraphQLContext`), so one schema serves every request.
 */
import {
  type AnySchema,
  type FieldManifest,
  fieldManifest,
  type SchemaManifest,
  type TypeManifest,
  VandraError,
} from '@vandracms/core'
import {
  GraphQLBoolean,
  GraphQLEnumType,
  type GraphQLFieldConfig,
  type GraphQLFieldConfigArgumentMap,
  type GraphQLFieldConfigMap,
  GraphQLFloat,
  GraphQLID,
  type GraphQLInputFieldConfigMap,
  GraphQLInputObjectType,
  type GraphQLInputType,
  GraphQLInt,
  GraphQLInterfaceType,
  GraphQLList,
  GraphQLNonNull,
  type GraphQLNullableOutputType,
  type GraphQLNullableType,
  GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  GraphQLUnionType,
  Kind,
  type ValueNode,
} from 'graphql'
import {
  type GraphQLContext,
  resolveAnyDocument,
  resolveDocument,
  resolveList,
  resolveSingleton,
  type Site,
} from './resolve.js'

// ---------------------------------------------------------------------------
// What the resolvers read from the schema
// ---------------------------------------------------------------------------

/** What a GraphQL field stands for, kept in its `extensions.vandra`. */
export type FieldMeta =
  /** A system field such as `_id`, selected by name. */
  | { kind: 'system' }
  /** `_key`, `_type` on members, `_status` and `_incomplete`: returned without being selected. */
  | { kind: 'given' }
  /** A field of the schema. */
  | { kind: 'field'; field: FieldManifest }
  /** A reverse lookup, stored in the row under `key` followed by the response key. */
  | { kind: 'referencedBy'; type: string; field: string; count: boolean; key: string }

/** What a GraphQL object type stands for, kept in its `extensions.vandra`. */
export type TypeMeta =
  | { kind: 'document'; type: string; localized: boolean }
  | { kind: 'object' }
  | { kind: 'member'; tag: string }
  | { kind: 'asset' }
  | { kind: 'list'; type: string }

export function fieldMeta(field: { extensions: Readonly<Record<string, unknown>> }): FieldMeta | undefined {
  return field.extensions.vandra as FieldMeta | undefined
}

export function typeMeta(type: { extensions: Readonly<Record<string, unknown>> }): TypeMeta | undefined {
  return type.extensions.vandra as TypeMeta | undefined
}

export interface SchemaOptions {
  /** Offer `search` on list fields. Set it when the store declares full text search. */
  search?: boolean
  /** Extra fields on every asset, from the schema's `assetFields`. */
  assetFields?: Record<string, FieldManifest>
}

/** The interface every document type implements. */
export const DOCUMENT_INTERFACE = 'VandraDocument'
/** The type of a resolved asset field. */
export const ASSET_OBJECT = 'ResolvedAsset'

/** Names the generated schema always uses, so no document type may take them. */
const BUILT_IN_NAMES = [
  'Query',
  DOCUMENT_INTERFACE,
  ASSET_OBJECT,
  'AssetCrop',
  'AssetHotspot',
  'DateTime',
  'Date',
  'JSON',
  'Perspective',
  'SortDirection',
  'IDFilter',
  'StringFilter',
  'FloatFilter',
  'BooleanFilter',
  'DateTimeFilter',
  'DateFilter',
  'EnumFilter',
  'ExistsFilter',
  'StringListFilter',
  'FloatListFilter',
  'BooleanListFilter',
  'DateTimeListFilter',
  'DateListFilter',
  'EnumListFilter',
  'ReferenceListFilter',
  'ReferenceIdWhere',
  'String',
  'Int',
  'Float',
  'Boolean',
  'ID',
]

const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/

const SORTABLE_KINDS = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])
const SORTABLE_SYSTEM = ['_id', '_createdAt', '_updatedAt']

/** `blogPost` becomes `BlogPost`, `seo.page` becomes `SeoPage`. */
export function graphqlTypeName(typeName: string): string {
  return typeName
    .split('.')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

/** The root field that reads one document: `blogPost`, `seoPage`. */
export function graphqlFieldName(typeName: string): string {
  const name = graphqlTypeName(typeName)
  return name.charAt(0).toLowerCase() + name.slice(1)
}

function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/** A required item or value. */
function nonNull<T extends GraphQLNullableType>(type: T): GraphQLNonNull<T> {
  return new GraphQLNonNull(type)
}

/** A list of required input values. */
function inputList(type: GraphQLInputType & GraphQLNullableType): GraphQLList<GraphQLInputType> {
  return new GraphQLList(nonNull(type)) as GraphQLList<GraphQLInputType>
}

/** A list of required output values. */
function outputList(type: GraphQLOutputType & GraphQLNullableType): GraphQLList<GraphQLOutputType> {
  return new GraphQLList(nonNull(type)) as GraphQLList<GraphQLOutputType>
}

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

function literal(node: ValueNode, variables: Record<string, unknown> | null | undefined): unknown {
  switch (node.kind) {
    case Kind.NULL:
      return null
    case Kind.INT:
    case Kind.FLOAT:
      return Number(node.value)
    case Kind.STRING:
    case Kind.ENUM:
      return node.value
    case Kind.BOOLEAN:
      return node.value
    case Kind.LIST:
      return node.values.map((item) => literal(item, variables))
    case Kind.OBJECT:
      return Object.fromEntries(
        node.fields.map((field) => [field.name.value, literal(field.value, variables)]),
      )
    case Kind.VARIABLE:
      return variables?.[node.name.value]
    default:
      return undefined
  }
}

function stringScalar(name: string, description: string): GraphQLScalarType<string, string> {
  const check = (value: unknown): string => {
    if (typeof value !== 'string') throw new TypeError(`${name} must be a string.`)
    return value
  }
  return new GraphQLScalarType<string, string>({
    name,
    description,
    serialize: check,
    parseValue: check,
    parseLiteral: (node) => {
      if (node.kind !== Kind.STRING) throw new TypeError(`${name} must be a string.`)
      return node.value
    },
  })
}

const DateTimeScalar = stringScalar(
  'DateTime',
  'A date and time as an ISO 8601 string, such as 2026-12-15T10:00:00.000Z.',
)
const DateScalar = stringScalar('Date', 'A calendar date as YYYY-MM-DD.')
const JSONScalar = new GraphQLScalarType({
  name: 'JSON',
  description: 'Any JSON value. Rich text fields are Portable Text, as stored.',
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: (node, variables) => literal(node, variables as Record<string, unknown> | undefined),
})

const PerspectiveEnum = new GraphQLEnumType({
  name: 'Perspective',
  description: 'Which copy of each document to read. DRAFT needs the permission to read drafts.',
  values: { PUBLISHED: { value: 'published' }, DRAFT: { value: 'draft' } },
})

const SortDirectionEnum = new GraphQLEnumType({
  name: 'SortDirection',
  values: { ASC: { value: 'asc' }, DESC: { value: 'desc' } },
})

const CropType = new GraphQLObjectType({
  name: 'AssetCrop',
  description: 'How much of each edge is cut off, as fractions of the width or height.',
  fields: {
    top: { type: nonNull(GraphQLFloat) },
    bottom: { type: nonNull(GraphQLFloat) },
    left: { type: nonNull(GraphQLFloat) },
    right: { type: nonNull(GraphQLFloat) },
  },
})

const HotspotType = new GraphQLObjectType({
  name: 'AssetHotspot',
  description: 'The point to keep in view when cropping, as fractions of the width and height.',
  fields: { x: { type: nonNull(GraphQLFloat) }, y: { type: nonNull(GraphQLFloat) } },
})

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

function filterType(
  name: string,
  value: GraphQLScalarType,
  ops: { comparison?: boolean; text?: boolean; equality?: boolean },
): GraphQLInputObjectType {
  const fields: GraphQLInputFieldConfigMap = {}
  if (ops.equality !== false) {
    fields.eq = { type: value }
    fields.ne = { type: value }
    fields.in = { type: inputList(value) }
    fields.nin = { type: inputList(value) }
  }
  if (ops.comparison) {
    fields.lt = { type: value }
    fields.lte = { type: value }
    fields.gt = { type: value }
    fields.gte = { type: value }
  }
  if (ops.text) {
    fields.contains = { type: GraphQLString, description: 'A substring of the value.' }
    fields.startsWith = { type: GraphQLString }
  }
  fields.exists = { type: GraphQLBoolean, description: 'false matches documents where the field is absent.' }
  return new GraphQLInputObjectType({ name, fields })
}

const IDFilter = filterType('IDFilter', GraphQLString, {})
const StringFilter = filterType('StringFilter', GraphQLString, { comparison: true, text: true })
const FloatFilter = filterType('FloatFilter', GraphQLFloat, { comparison: true })
const BooleanFilter = filterType('BooleanFilter', GraphQLBoolean, {})
const DateTimeFilter = filterType('DateTimeFilter', DateTimeScalar, { comparison: true })
const DateFilter = filterType('DateFilter', DateScalar, { comparison: true })
const EnumFilter = filterType('EnumFilter', GraphQLString, {})
const ExistsFilter = new GraphQLInputObjectType({
  name: 'ExistsFilter',
  fields: { exists: { type: GraphQLBoolean } },
})

function listFilter(name: string, item: GraphQLScalarType): GraphQLInputObjectType {
  return new GraphQLInputObjectType({
    name,
    fields: {
      contains: { type: item, description: 'Matches lists that hold this value.' },
      exists: { type: GraphQLBoolean },
    },
  })
}

const LIST_FILTERS: Record<string, GraphQLInputObjectType> = {
  string: listFilter('StringListFilter', GraphQLString),
  number: listFilter('FloatListFilter', GraphQLFloat),
  boolean: listFilter('BooleanListFilter', GraphQLBoolean),
  datetime: listFilter('DateTimeListFilter', DateTimeScalar),
  date: listFilter('DateListFilter', DateScalar),
  enum: listFilter('EnumListFilter', GraphQLString),
  reference: listFilter('ReferenceListFilter', GraphQLID),
}

const SCALAR_FILTERS: Record<string, GraphQLInputObjectType> = {
  string: StringFilter,
  number: FloatFilter,
  boolean: BooleanFilter,
  datetime: DateTimeFilter,
  date: DateFilter,
  enum: EnumFilter,
}

const ReferenceIdWhere = new GraphQLInputObjectType({
  name: 'ReferenceIdWhere',
  description: 'A filter on the document a reference points at, by id.',
  fields: { _id: { type: IDFilter } },
})

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

interface DocEntry {
  manifest: TypeManifest
  name: string
  object: GraphQLObjectType
  /** Reverse lookups other types add to this one. */
  reverse: GraphQLFieldConfigMap<unknown, unknown>
  /** The prefix reverse lookups are stored under in a row. */
  reverseKey: string
}

class Builder {
  readonly #manifest: SchemaManifest
  readonly #options: SchemaOptions
  readonly #owners = new Map<string, string>()
  readonly #docs = new Map<string, DocEntry>()
  readonly #refUnions = new Map<string, GraphQLUnionType>()
  readonly #inputs = new Map<string, GraphQLInputObjectType>()
  readonly #document: GraphQLInterfaceType
  #asset: GraphQLObjectType | undefined

  constructor(manifest: SchemaManifest, options: SchemaOptions) {
    this.#manifest = manifest
    this.#options = options
    for (const name of BUILT_IN_NAMES) this.#owners.set(name, 'the GraphQL schema itself')
    this.#document = new GraphQLInterfaceType({
      name: DOCUMENT_INTERFACE,
      description: 'Fields every document has.',
      fields: () => this.#systemFields(false),
      resolveType: (value) => this.#docName((value as { _type?: unknown })._type),
    })
  }

  /** Take a GraphQL name for `owner`, or say clearly which two things want it. */
  claim(name: string, owner: string): string {
    if (!GRAPHQL_NAME.test(name) || name.startsWith('__'))
      throw new VandraError(
        'invalid_schema',
        `GraphQL: ${owner} would be named "${name}", which GraphQL does not allow.`,
      )
    const other = this.#owners.get(name)
    if (other !== undefined)
      throw new VandraError(
        'invalid_schema',
        `GraphQL: ${owner} and ${other} would both be named "${name}". Rename one of them to use @vandracms/graphql.`,
      )
    this.#owners.set(name, owner)
    return name
  }

  #docName(type: unknown): string | undefined {
    return typeof type === 'string' ? this.#docs.get(type)?.name : undefined
  }

  build(): GraphQLSchema {
    // Every document type gets its object first, so references can point at any of them.
    for (const type of this.#manifest.types) {
      const name = this.claim(graphqlTypeName(type.name), `the type "${type.name}"`)
      const fieldNames = Object.keys(type.fields)
      let reverseKey = 'rb'
      while (fieldNames.some((field) => field.startsWith(reverseKey))) reverseKey += 'x'
      const entry: DocEntry = {
        manifest: type,
        name,
        reverse: {},
        reverseKey,
        object: new GraphQLObjectType({
          name,
          description: type.description,
          interfaces: [this.#document],
          extensions: {
            vandra: { kind: 'document', type: type.name, localized: type.localized } satisfies TypeMeta,
          },
          fields: () => this.#docFields(entry),
        }),
      }
      this.#docs.set(type.name, entry)
    }
    for (const entry of this.#docs.values()) this.#addReverse(entry)

    const site: Site = { locales: this.#manifest.locales, defaultLocale: this.#manifest.defaultLocale }
    const query: GraphQLFieldConfigMap<unknown, unknown> = {}
    const rootOwners = new Map<string, string>()
    const root = (field: string, owner: string, config: GraphQLFieldConfig<unknown, unknown>) => {
      const other = rootOwners.get(field)
      if (other !== undefined)
        throw new VandraError(
          'invalid_schema',
          `GraphQL: ${owner} and ${other} would both use the query field "${field}". Rename one of them to use @vandracms/graphql.`,
        )
      rootOwners.set(field, owner)
      query[field] = config
    }

    root('documentById', 'the query for any document', {
      type: this.#document,
      description: 'Any document by id, whatever its type. Null when it does not exist or cannot be read.',
      args: { id: { type: nonNull(GraphQLID) }, ...this.#readArgs() },
      resolve: (_source, args, context, info) =>
        resolveAnyDocument(site, (type) => this.#docName(type), args, context as GraphQLContext, info),
    })

    for (const entry of this.#docs.values()) {
      const type = entry.manifest
      const single = graphqlFieldName(type.name)
      if (type.singleton) {
        root(single, `the singleton "${type.name}"`, {
          type: entry.object,
          description: type.description ?? `The "${type.name}" singleton.`,
          args: this.#readArgs(),
          resolve: (_source, args, context, info) =>
            resolveSingleton(site, type, args, context as GraphQLContext, info),
        })
        continue
      }
      root(single, `the type "${type.name}"`, {
        type: entry.object,
        description: `One "${type.name}" by id. Null when it does not exist or cannot be read.`,
        args: { id: { type: nonNull(GraphQLID) }, ...this.#readArgs() },
        resolve: (_source, args, context, info) =>
          resolveDocument(site, type, args, context as GraphQLContext, info),
      })
      root(`all${entry.name}`, `the type "${type.name}"`, {
        type: nonNull(this.#listType(entry)),
        description: `A page of "${type.name}" documents.`,
        args: {
          where: { type: this.#where(entry) },
          orderBy: { type: inputList(this.#orderBy(entry)) },
          limit: {
            type: GraphQLInt,
            description: "How many to return. Defaults to the plugin's defaultLimit.",
          },
          offset: { type: GraphQLInt },
          cursor: { type: GraphQLString, description: 'The cursor from a previous page. Excludes offset.' },
          ...(this.#options.search
            ? { search: { type: GraphQLString, description: 'Full text search.' } }
            : {}),
          ...this.#readArgs(true),
        },
        resolve: (_source, args, context, info) =>
          resolveList(site, type, args, context as GraphQLContext, info),
      })
    }

    return new GraphQLSchema({
      query: new GraphQLObjectType({ name: 'Query', fields: query }),
      types: [...this.#docs.values()].map((entry) => entry.object),
    })
  }

  /** Arguments every read takes: perspective, and locale where the schema has locales. */
  #readArgs(list = false): GraphQLFieldConfigArgumentMap {
    const args: GraphQLFieldConfigArgumentMap = {
      perspective: { type: PerspectiveEnum, description: 'Defaults to PUBLISHED.' },
    }
    if (this.#manifest.locales.length > 0) {
      args.locale = {
        type: GraphQLString,
        description: `One of ${this.#manifest.locales.join(', ')}. Defaults to the default locale, so localised fields are always single values.`,
      }
      args.fallback = {
        type: inputList(GraphQLString),
        description: 'Locales tried, in order, before the default locale.',
      }
      if (list)
        args.includeFallback = {
          type: GraphQLBoolean,
          description:
            'Add, for each document with no version in the locale, its version from the fallback chain.',
        }
    }
    return args
  }

  // -------------------------------------------------------------------------
  // Output types
  // -------------------------------------------------------------------------

  #systemFields(localized: boolean): GraphQLFieldConfigMap<unknown, unknown> {
    const system = { kind: 'system' } satisfies FieldMeta
    const given = { kind: 'given' } satisfies FieldMeta
    const fields: GraphQLFieldConfigMap<unknown, unknown> = {
      _id: { type: nonNull(GraphQLID), extensions: { vandra: system } },
      _type: { type: nonNull(GraphQLString), extensions: { vandra: system } },
      _rev: { type: nonNull(GraphQLString), extensions: { vandra: system } },
      _createdAt: { type: nonNull(DateTimeScalar), extensions: { vandra: system } },
      _updatedAt: { type: nonNull(DateTimeScalar), extensions: { vandra: system } },
      _updatedBy: {
        type: nonNull(GraphQLString),
        description: 'The actor id of the last change.',
        extensions: { vandra: system },
      },
      _status: {
        type: GraphQLString,
        description: 'In the DRAFT perspective, which copy this is: draft or published.',
        extensions: { vandra: given },
      },
      _incomplete: {
        type: GraphQLBoolean,
        description:
          'In the DRAFT perspective, true when the document does not yet pass complete validation.',
        extensions: { vandra: given },
      },
    }
    if (localized) {
      fields._locale = { type: nonNull(GraphQLString), extensions: { vandra: system } }
      fields._translationKey = { type: nonNull(GraphQLString), extensions: { vandra: system } }
    }
    return fields
  }

  #docFields(entry: DocEntry): GraphQLFieldConfigMap<unknown, unknown> {
    const fields = this.#systemFields(entry.manifest.localized)
    for (const [name, field] of Object.entries(entry.manifest.fields))
      fields[name] = this.#fieldConfig(field, `${entry.name}_${pascal(name)}`)
    for (const [name, config] of Object.entries(entry.reverse)) {
      if (Object.hasOwn(fields, name))
        throw new VandraError(
          'invalid_schema',
          `GraphQL: the reverse lookup "${name}" on "${entry.manifest.name}" has the name of one of its fields. Rename the field to use @vandracms/graphql.`,
        )
      fields[name] = config
    }
    return fields
  }

  #fieldConfig(field: FieldManifest, path: string): GraphQLFieldConfig<unknown, unknown> {
    return {
      type: this.#output(field, path),
      description: field.description,
      extensions: { vandra: { kind: 'field', field } satisfies FieldMeta },
    }
  }

  #output(field: FieldManifest, path: string): GraphQLNullableOutputType {
    switch (field.kind) {
      case 'string':
        return GraphQLString
      case 'number':
        return GraphQLFloat
      case 'boolean':
        return GraphQLBoolean
      case 'datetime':
        return DateTimeScalar
      case 'date':
        return DateScalar
      case 'json':
      case 'richText':
        return JSONScalar
      case 'enum':
        return this.#enum(field.values ?? [], path)
      case 'object':
        return this.#object(field.fields ?? {}, path, { kind: 'object' })
      case 'array':
        return outputList(field.of ? this.#output(field.of, path) : JSONScalar)
      case 'union':
        return this.#union(field.members ?? {}, path)
      case 'reference':
        return this.#reference(field.to ?? [])
      case 'asset':
        return field.fields && Object.keys(field.fields).length > 0
          ? this.#assetObject(path, field.fields)
          : this.#assetObject(ASSET_OBJECT)
      default:
        return JSONScalar
    }
  }

  #enum(values: readonly string[], path: string): GraphQLScalarType | GraphQLEnumType {
    // A value GraphQL cannot name, such as "in-progress", leaves the field a string.
    if (
      values.length === 0 ||
      values.some((value) => !GRAPHQL_NAME.test(value) || ['true', 'false', 'null'].includes(value))
    )
      return GraphQLString
    return new GraphQLEnumType({
      name: this.claim(path, `the enum at "${path}"`),
      values: Object.fromEntries(values.map((value) => [value, { value }])),
    })
  }

  #object(
    fields: Record<string, FieldManifest>,
    path: string,
    meta: TypeMeta,
    extra?: GraphQLFieldConfigMap<unknown, unknown>,
  ): GraphQLObjectType {
    return new GraphQLObjectType({
      name: this.claim(path, `the object at "${path}"`),
      extensions: { vandra: meta },
      fields: () => {
        const out: GraphQLFieldConfigMap<unknown, unknown> = {
          ...extra,
          _key: {
            type: GraphQLString,
            description: 'The key of this item in its list.',
            extensions: { vandra: { kind: 'given' } satisfies FieldMeta },
          },
        }
        for (const [name, field] of Object.entries(fields))
          out[name] = this.#fieldConfig(field, `${path}_${pascal(name)}`)
        return out
      },
    })
  }

  #union(members: Record<string, FieldManifest>, path: string): GraphQLUnionType {
    const byTag = new Map<string, GraphQLObjectType>()
    for (const [tag, member] of Object.entries(members))
      byTag.set(
        tag,
        this.#object(
          member.fields ?? {},
          `${path}_${pascal(tag)}`,
          { kind: 'member', tag },
          {
            _type: {
              type: nonNull(GraphQLString),
              description: 'The tag of this member.',
              extensions: { vandra: { kind: 'given' } satisfies FieldMeta },
            },
          },
        ),
      )
    return new GraphQLUnionType({
      name: this.claim(path, `the union at "${path}"`),
      types: [...byTag.values()],
      resolveType: (value) => byTag.get((value as { _type?: string })._type ?? '')?.name,
    })
  }

  #reference(to: readonly string[]): GraphQLNullableOutputType {
    const targets = to.filter((name) => this.#docs.has(name))
    if (targets.length === 0) return JSONScalar
    if (targets.length === 1) return this.#docs.get(targets[0]!)!.object
    const key = [...targets].sort().join(' ')
    let union = this.#refUnions.get(key)
    if (!union) {
      const entries = targets.map((name) => this.#docs.get(name)!)
      const name = entries.map((entry) => entry.name).join('Or')
      union = new GraphQLUnionType({
        name: this.claim(name, `the reference to ${targets.map((t) => `"${t}"`).join(', ')}`),
        types: entries.map((entry) => entry.object),
        resolveType: (value) => this.#docName((value as { _type?: unknown })._type),
      })
      this.#refUnions.set(key, union)
    }
    return union
  }

  #assetObject(name: string, perUse?: Record<string, FieldManifest>): GraphQLObjectType {
    if (name === ASSET_OBJECT && this.#asset) return this.#asset
    const inner = { kind: 'given' } satisfies FieldMeta
    const base: GraphQLFieldConfigMap<unknown, unknown> = {
      _ref: {
        type: nonNull(GraphQLID),
        description: 'The id of the asset document.',
        extensions: { vandra: inner },
      },
      url: { type: nonNull(GraphQLString), extensions: { vandra: inner } },
      mimeType: { type: nonNull(GraphQLString), extensions: { vandra: inner } },
      width: { type: GraphQLInt, extensions: { vandra: inner } },
      height: { type: GraphQLInt, extensions: { vandra: inner } },
      lqip: {
        type: GraphQLString,
        description: 'A tiny placeholder image as a data URL.',
        extensions: { vandra: inner },
      },
      alt: {
        type: GraphQLString,
        description: "This use's alt text, else the asset's.",
        extensions: { vandra: inner },
      },
      crop: { type: CropType, extensions: { vandra: inner } },
      hotspot: { type: HotspotType, extensions: { vandra: inner } },
    }
    const object = new GraphQLObjectType({
      name: name === ASSET_OBJECT ? name : this.claim(name, `the asset field at "${name}"`),
      description:
        "An asset field, resolved: the file's URL and details with this use's alt text, crop and hotspot.",
      extensions: { vandra: { kind: 'asset' } satisfies TypeMeta },
      fields: () => {
        const out = { ...base }
        const extra = { ...this.#options.assetFields, ...perUse }
        for (const [field, def] of Object.entries(extra))
          if (!Object.hasOwn(out, field))
            out[field] = {
              ...this.#fieldConfig(def, `${name}_${pascal(field)}`),
              extensions: { vandra: inner },
            }
        return out
      },
    })
    if (name === ASSET_OBJECT) this.#asset = object
    return object
  }

  #listType(entry: DocEntry): GraphQLObjectType {
    return new GraphQLObjectType({
      name: this.claim(`${entry.name}List`, `the list of "${entry.manifest.name}"`),
      extensions: { vandra: { kind: 'list', type: entry.manifest.name } satisfies TypeMeta },
      fields: {
        items: { type: nonNull(outputList(entry.object)) },
        count: { type: GraphQLInt, description: 'Every match, ignoring paging.' },
        cursor: {
          type: GraphQLString,
          description: 'Pass it as cursor for the next page. Null on the last page.',
        },
      },
    })
  }

  // -------------------------------------------------------------------------
  // Reverse references
  // -------------------------------------------------------------------------

  /** Give every type a reference can point at a lookup of the documents that point at it. */
  #addReverse(source: DocEntry): void {
    for (const [fieldName, field] of Object.entries(source.manifest.fields)) {
      const ref = field.kind === 'array' ? field.of : field
      if (ref?.kind !== 'reference') continue
      for (const target of new Set(ref.to ?? [])) {
        const entry = this.#docs.get(target)
        if (!entry) continue
        const name = `referencedBy${source.name}${pascal(fieldName)}`
        const meta = (count: boolean): FieldMeta => ({
          kind: 'referencedBy',
          type: source.manifest.name,
          field: fieldName,
          count,
          key: entry.reverseKey,
        })
        const read = (_value: unknown, _args: unknown, _context: unknown, info: GraphQLResolveInfo) =>
          (_value as Record<string, unknown>)[`${entry.reverseKey}${String(info.path.key)}`]
        entry.reverse[name] = {
          type: nonNull(outputList(source.object)),
          description: `The "${source.manifest.name}" documents whose "${fieldName}" points here.`,
          args: {
            where: { type: this.#where(source) },
            orderBy: { type: inputList(this.#orderBy(source)) },
            limit: { type: GraphQLInt, description: 'Defaults to 20.' },
          },
          extensions: { vandra: meta(false) },
          resolve: read,
        }
        entry.reverse[`${name}Count`] = {
          type: nonNull(GraphQLInt),
          description: `How many "${source.manifest.name}" documents have a "${fieldName}" that points here.`,
          args: { where: { type: this.#where(source) } },
          extensions: { vandra: meta(true) },
          resolve: read,
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Filters and order
  // -------------------------------------------------------------------------

  #input(name: string, owner: string, fields: () => GraphQLInputFieldConfigMap): GraphQLInputObjectType {
    let input = this.#inputs.get(name)
    if (!input) {
      input = new GraphQLInputObjectType({ name: this.claim(name, owner), fields })
      this.#inputs.set(name, input)
    }
    return input
  }

  /** The filter of a list: the type's fields, system fields and the combinators. */
  #where(entry: DocEntry): GraphQLInputObjectType {
    const name = `${entry.name}Where`
    return this.#input(name, `the filter of "${entry.manifest.name}"`, () => {
      const self = this.#inputs.get(name)!
      return {
        ...this.#systemFilters(entry.manifest.localized),
        ...this.#fieldFilters(entry.manifest.fields, entry.name, true),
        _and: { type: inputList(self), description: 'Every filter must match.' },
        _or: { type: inputList(self), description: 'At least one filter must match.' },
        _not: { type: self, description: 'The filter must not match.' },
      }
    })
  }

  /** A filter through a reference, one level deep: the target's fields, with no combinators. */
  #referenceWhere(entry: DocEntry): GraphQLInputObjectType {
    return this.#input(
      `${entry.name}ReferenceWhere`,
      `the reference filter of "${entry.manifest.name}"`,
      () => ({
        ...this.#systemFilters(entry.manifest.localized),
        ...this.#fieldFilters(entry.manifest.fields, `${entry.name}Reference`, false),
      }),
    )
  }

  #systemFilters(localized: boolean): GraphQLInputFieldConfigMap {
    const fields: GraphQLInputFieldConfigMap = {
      _id: { type: IDFilter },
      _createdAt: { type: DateTimeFilter },
      _updatedAt: { type: DateTimeFilter },
      _updatedBy: { type: IDFilter },
    }
    if (localized) {
      fields._locale = { type: IDFilter }
      fields._translationKey = { type: IDFilter }
    }
    return fields
  }

  #fieldFilters(
    fields: Record<string, FieldManifest>,
    path: string,
    deep: boolean,
  ): GraphQLInputFieldConfigMap {
    const out: GraphQLInputFieldConfigMap = {}
    for (const [name, field] of Object.entries(fields)) {
      const type = this.#fieldFilter(field, `${path}_${pascal(name)}`, deep)
      if (type) out[name] = { type, description: field.description }
    }
    return out
  }

  #fieldFilter(field: FieldManifest, path: string, deep: boolean): GraphQLInputType | undefined {
    const scalar = SCALAR_FILTERS[field.kind]
    if (scalar) return scalar
    switch (field.kind) {
      case 'object': {
        const nested = field.fields ?? {}
        if (Object.keys(nested).length === 0) return ExistsFilter
        const name = `${path}${deep ? '' : 'Shallow'}Where`
        return this.#input(name, `the filter at "${path}"`, () => this.#fieldFilters(nested, path, deep))
      }
      case 'array': {
        const item = field.of?.kind
        return (item && LIST_FILTERS[item]) || ExistsFilter
      }
      case 'reference': {
        const targets = (field.to ?? []).filter((name) => this.#docs.has(name))
        if (deep && targets.length === 1) return this.#referenceWhere(this.#docs.get(targets[0]!)!)
        return ReferenceIdWhere
      }
      default:
        return ExistsFilter
    }
  }

  #orderBy(entry: DocEntry): GraphQLInputObjectType {
    return this.#input(`${entry.name}OrderBy`, `the order of "${entry.manifest.name}"`, () => {
      const values: Record<string, { value: string }> = {}
      for (const name of SORTABLE_SYSTEM) values[name] = { value: name }
      for (const [name, field] of Object.entries(entry.manifest.fields))
        if (SORTABLE_KINDS.has(field.kind) && !['true', 'false', 'null'].includes(name))
          values[name] = { value: name }
      const sortField = new GraphQLEnumType({
        name: this.claim(`${entry.name}SortField`, `the sort fields of "${entry.manifest.name}"`),
        values,
      })
      return {
        field: { type: nonNull(sortField) },
        direction: { type: SortDirectionEnum, defaultValue: 'asc' },
      }
    })
  }
}

/** Build the GraphQL schema for a schema manifest. Throws `invalid_schema` when two names meet. */
export function buildGraphQLSchema(manifest: SchemaManifest, options: SchemaOptions = {}): GraphQLSchema {
  const schema = new Builder(manifest, options).build()
  // Every thunk runs here, so a clash of names fails now and not on the first request.
  schema.getTypeMap()
  for (const type of Object.values(schema.getTypeMap()))
    if ('getFields' in type && typeof type.getFields === 'function') type.getFields()
  return schema
}

/** The GraphQL schema for a Vandra schema, with its asset fields. */
export function graphqlSchemaOf(
  schema: AnySchema,
  options: Omit<SchemaOptions, 'assetFields'> = {},
): GraphQLSchema {
  const assetFields: Record<string, FieldManifest> = {}
  for (const [name, field] of Object.entries(
    schema.assetFields as Record<string, { def: Parameters<typeof fieldManifest>[0] }>,
  ))
    assetFields[name] = fieldManifest(field.def)
  return buildGraphQLSchema(schema.toJSON(), { ...options, assetFields })
}
