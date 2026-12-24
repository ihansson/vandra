/**
 * Maps a rich text field in the schema manifest onto the schema the Portable
 * Text editor reads. The Studio never imports `schema.ts`, so this works from
 * the manifest alone (spec section 08).
 */
import { defineSchema, type FieldDefinition, type SchemaDefinition } from '@portabletext/schema'
import {
  DEFAULT_RICH_TEXT_DECORATORS,
  DEFAULT_RICH_TEXT_LISTS,
  DEFAULT_RICH_TEXT_STYLES,
  type FieldManifest,
} from '@vandracms/core'

/** Vandra field kinds collapse onto the kinds the editor schema knows. */
function toFieldDefinition(name: string, field: FieldManifest): FieldDefinition {
  switch (field.kind) {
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
      // Vandra checks their contents against its own schema.
      return { name, type: 'object' }
  }
}

function members(record: Record<string, FieldManifest> | undefined) {
  return Object.entries(record ?? {}).map(([name, member]) => ({
    name,
    fields: Object.entries(member.fields ?? {}).map(([fieldName, field]) =>
      toFieldDefinition(fieldName, field),
    ),
  }))
}

export interface RichTextConfig {
  styles: string[]
  lists: string[]
  decorators: string[]
  annotations: Record<string, FieldManifest>
  blocks: Record<string, FieldManifest>
}

/** What the field allows, with core's defaults filled in. */
export function richTextConfig(field: FieldManifest): RichTextConfig {
  if (field.kind !== 'richText') throw new TypeError(`Expected a richText field, got ${field.kind}`)
  const styles = [...(field.styles ?? DEFAULT_RICH_TEXT_STYLES)]
  // Portable Text treats `normal` as the paragraph style. Every text block needs one.
  if (!styles.includes('normal')) styles.unshift('normal')
  return {
    styles,
    lists: [...(field.lists ?? DEFAULT_RICH_TEXT_LISTS)],
    decorators: [...(field.decorators ?? DEFAULT_RICH_TEXT_DECORATORS)],
    annotations: field.annotations ?? {},
    blocks: field.blocks ?? {},
  }
}

export function toSchemaDefinition(field: FieldManifest): SchemaDefinition {
  const config = richTextConfig(field)
  return defineSchema({
    styles: config.styles.map((name) => ({ name })),
    lists: config.lists.map((name) => ({ name })),
    decorators: config.decorators.map((name) => ({ name })),
    annotations: members(config.annotations),
    blockObjects: members(config.blocks),
  })
}
