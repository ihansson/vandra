/**
 * Maps a Vandra `f.richText(...)` field onto the schema shared by the
 * Portable Text editor and the Markdown converter. Both libraries read the
 * same `@portabletext/schema` definition, so one mapping serves the Studio
 * editor and the agent-facing Markdown path.
 */

import {
  compileSchema,
  defineSchema,
  type FieldDefinition,
  type Schema,
  type SchemaDefinition,
} from '@portabletext/schema'
import {
  type AnyField,
  DEFAULT_RICH_TEXT_DECORATORS,
  DEFAULT_RICH_TEXT_LISTS,
  DEFAULT_RICH_TEXT_STYLES,
} from '@vandra/core'

type Def = AnyField['def']

/** Vandra field kinds collapse onto the five kinds the editor schema knows. */
function toFieldDefinition(name: string, field: AnyField): FieldDefinition {
  const def: Def = field.def
  switch (def.kind) {
    case 'number':
      return { name, type: 'number' }
    case 'boolean':
      return { name, type: 'boolean' }
    case 'string':
    case 'datetime':
    case 'date':
    case 'enum':
      return { name, type: 'string' }
    case 'array':
    case 'richText':
      return { name, type: 'array' }
    default:
      // object, union, reference, asset, json: opaque objects to the editor.
      // Vandra validates their contents with its own schema.
      return { name, type: 'object' }
  }
}

function membersToDefinitions(members: Record<string, AnyField> | undefined) {
  return Object.entries(members ?? {}).map(([name, member]) => ({
    name,
    fields: Object.entries(member.def.fields ?? {}).map(([fieldName, f]) => toFieldDefinition(fieldName, f)),
  }))
}

export function toSchemaDefinition(field: AnyField): SchemaDefinition {
  const def = field.def
  if (def.kind !== 'richText') throw new TypeError(`Expected a richText field, got ${def.kind}`)
  const styles = [...(def.styles ?? DEFAULT_RICH_TEXT_STYLES)]
  // Portable Text treats `normal` as the paragraph style. Every text block needs one.
  if (!styles.includes('normal')) styles.unshift('normal')
  return defineSchema({
    styles: styles.map((name) => ({ name })),
    lists: [...(def.lists ?? DEFAULT_RICH_TEXT_LISTS)].map((name) => ({ name })),
    decorators: [...(def.decorators ?? DEFAULT_RICH_TEXT_DECORATORS)].map((name) => ({ name })),
    annotations: membersToDefinitions(def.annotations),
    blockObjects: membersToDefinitions(def.blocks),
  })
}

export function toCompiledSchema(field: AnyField): Schema {
  return compileSchema(toSchemaDefinition(field))
}
