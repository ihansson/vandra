import type { Condition } from './condition.js'
import type { FieldDef, FieldKind } from './fields.js'
import type { SchemaStudioHints } from './schema.js'
import type { AnyTypeDef, TypeStudioHints } from './type.js'

/**
 * The serialisable description of a schema (spec section 04). The Studio, the
 * MCP surface, GraphQL and non-TypeScript clients read this. The TypeScript
 * value stays the single source of truth.
 */
export interface SchemaManifest {
  manifestVersion: 1
  locales: string[]
  defaultLocale?: string
  types: TypeManifest[]
  plugins: Array<{ name: string; prefix: string }>
  /** Schema-wide Studio hints, such as type groups. Present only when the schema sets them. */
  studio?: SchemaStudioHints
}

export interface TypeManifest {
  name: string
  description?: string
  localized: boolean
  singleton: boolean
  /** Set when the type comes from a schema plugin. */
  plugin?: string
  fields: Record<string, FieldManifest>
  studio?: TypeStudioHints
}

export interface FieldManifest {
  kind: FieldKind
  /** The plugin field type name, when the field was made with `defineFieldType`. */
  typeName?: string
  description?: string
  required?: true
  /** Required to publish while this condition holds on the values beside the field. */
  requiredWhen?: Condition
  localized?: true
  weak?: true
  unique?: { scope?: string[] }
  /** A static default, or `{ dynamic: true }` when the default is computed at creation. */
  default?: { value: unknown } | { dynamic: true }
  min?: number
  max?: number
  /** True when custom validators run on the server that the manifest cannot describe. */
  customValidation?: true
  /** True when custom warning validators run on the server. Warnings never block. */
  customWarnings?: true
  studio?: Record<string, unknown>

  values?: string[]
  fields?: Record<string, FieldManifest>
  of?: FieldManifest
  members?: Record<string, FieldManifest>
  to?: string[]
  accept?: string
  styles?: string[]
  lists?: string[]
  decorators?: string[]
  annotations?: Record<string, FieldManifest>
  blocks?: Record<string, FieldManifest>
}

function mapRecord(record: Record<string, { def: Readonly<FieldDef> }>): Record<string, FieldManifest> {
  const out: Record<string, FieldManifest> = {}
  for (const [name, field] of Object.entries(record)) out[name] = fieldManifest(field.def)
  return out
}

export function fieldManifest(def: Readonly<FieldDef>): FieldManifest {
  const out: FieldManifest = { kind: def.kind }
  if (def.typeName) out.typeName = def.typeName
  if (def.description) out.description = def.description
  if (def.required) out.required = true
  if (def.requiredWhen) out.requiredWhen = def.requiredWhen
  if (def.localized) out.localized = true
  if (def.weak) out.weak = true
  if (def.unique) out.unique = def.unique.scope ? { scope: [...def.unique.scope] } : {}
  if (def.default !== undefined)
    out.default =
      typeof def.default === 'function'
        ? { dynamic: true }
        : { value: def.default instanceof Date ? def.default.toISOString() : def.default }
  if (def.min !== undefined) out.min = def.min
  if (def.max !== undefined) out.max = def.max
  if (def.validators?.length) out.customValidation = true
  if (def.warnings?.length) out.customWarnings = true
  if (def.studio) out.studio = def.studio
  if (def.values) out.values = [...def.values]
  if (def.fields && (def.kind === 'object' || Object.keys(def.fields).length > 0))
    out.fields = mapRecord(def.fields)
  if (def.of) out.of = fieldManifest(def.of.def)
  if (def.members) out.members = mapRecord(def.members)
  if (def.to) out.to = [...def.to]
  if (def.accept) out.accept = def.accept
  if (def.styles) out.styles = [...def.styles]
  if (def.lists) out.lists = [...def.lists]
  if (def.decorators) out.decorators = [...def.decorators]
  if (def.annotations && Object.keys(def.annotations).length > 0) out.annotations = mapRecord(def.annotations)
  if (def.blocks && Object.keys(def.blocks).length > 0) out.blocks = mapRecord(def.blocks)
  return out
}

export function typeManifest(type: AnyTypeDef, plugin?: string): TypeManifest {
  const out: TypeManifest = {
    name: type.name,
    localized: type.localized,
    singleton: type.singleton,
    fields: mapRecord(type.fields),
  }
  if (type.description) out.description = type.description
  if (plugin) out.plugin = plugin
  if (type.studio) out.studio = type.studio
  return out
}
