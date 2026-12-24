/**
 * The schema's conditional hints, read for the form and the type list:
 * `studio.hidden` and `studio.readOnly` on fields, `requiredWhen`, and
 * `studio.hidden` and `typeGroups` on types. Every condition goes through
 * core's `matchesCondition`, the same matcher validation uses.
 */
import {
  type Condition,
  type FieldManifest,
  matchesCondition,
  type SchemaManifest,
  type StudioTypeGroup,
  type TypeManifest,
} from '@vandracms/core'

type Values = Readonly<Record<string, unknown>>

/** What the context of a field is: the values beside it, the document and the caller's roles. */
export interface ConditionContext {
  values: Values | undefined
  document: Values
  roles: readonly string[]
}

function holds(hint: unknown, context: ConditionContext): boolean {
  if (hint === undefined || hint === false) return false
  if (hint === true) return true
  if (typeof hint !== 'object' || hint === null) return false
  return matchesCondition(hint as Condition, {
    values: context.values,
    document: context.document,
    roles: context.roles,
  })
}

/** How a field shows right now. */
export interface FieldState {
  hidden: boolean
  readOnly: boolean
  /** `required`, or `requiredWhen` while its condition holds. */
  required: boolean
}

export function fieldState(field: FieldManifest, context: ConditionContext): FieldState {
  return {
    hidden: holds(field.studio?.hidden, context),
    readOnly: holds(field.studio?.readOnly, context),
    required:
      field.required === true || (field.requiredWhen !== undefined && holds(field.requiredWhen, context)),
  }
}

/** Whether a type shows in the type list and "Go to". Its documents still open from anywhere else. */
export function typeShown(type: TypeManifest, roles: readonly string[]): boolean {
  return !holds(type.studio?.hidden, { values: undefined, document: {}, roles })
}

/** One section of the type list. `name` is undefined for the types in no group. */
export interface TypeSection {
  name?: string
  title?: string
  collapsed: boolean
  types: TypeManifest[]
}

/**
 * The type list's sections: one per `typeGroups` entry, in order, then the
 * types in no group in schema order. Types the caller cannot see are left
 * out, and so are groups that end up empty.
 */
export function typeSections(
  manifest: Pick<SchemaManifest, 'studio'>,
  types: readonly TypeManifest[],
): TypeSection[] {
  const groups = (manifest.studio?.typeGroups ?? []) as StudioTypeGroup[]
  const byName = new Map(types.map((type) => [type.name, type]))
  const grouped = new Set(groups.flatMap((group) => group.types))
  const sections: TypeSection[] = groups.map((group) => ({
    name: group.name,
    ...(group.title !== undefined ? { title: group.title } : {}),
    collapsed: group.collapsed === true,
    types: group.types.flatMap((name) => (byName.has(name) ? [byName.get(name)!] : [])),
  }))
  const rest = types.filter((type) => !grouped.has(type.name))
  if (rest.length) sections.push({ collapsed: false, types: rest })
  return sections.filter((section) => section.types.length > 0)
}

/** Whether any field of the type, at any depth, has `.warn()` validators. */
export function hasWarnings(fields: Record<string, FieldManifest> | undefined): boolean {
  for (const field of Object.values(fields ?? {})) {
    if (field.customWarnings) return true
    if (field.of && hasWarnings({ of: field.of })) return true
    for (const record of [field.fields, field.members, field.blocks, field.annotations])
      if (record && hasWarnings(record)) return true
  }
  return false
}

/** Whether any condition in the schema tests `$role`, so the Studio has to ask for the caller's roles. */
export function usesRoles(manifest: SchemaManifest): boolean {
  return JSON.stringify(manifest.types).includes('"$role"')
}

/**
 * Words from the schema in the Studio's language: the catalogue's message
 * under `schema.<path>`, such as `schema.page.groups.seo.title` or
 * `schema.typeGroups.blog.title`, else the words as the schema writes them.
 */
export function schemaText(
  strings: { has(key: string): boolean; t(key: string): string },
  path: string,
  written: string,
): string {
  const key = `schema.${path}`
  return strings.has(key) ? strings.t(key) : written
}

const STORAGE = 'vandra.studio.collapsed'

/** The collapsed sections the editor chose, per browser. Keys are `type:<type>:<group>` or `types:<group>`. */
export function readCollapsed(key: string, initial: boolean): boolean {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE) ?? '{}') as Record<string, boolean>
    return typeof saved[key] === 'boolean' ? saved[key] : initial
  } catch {
    return initial
  }
}

export function writeCollapsed(key: string, collapsed: boolean): void {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE) ?? '{}') as Record<string, boolean>
    saved[key] = collapsed
    globalThis.localStorage?.setItem(STORAGE, JSON.stringify(saved))
  } catch {
    // Private mode or a full quota: the choice lasts until the page closes.
  }
}
