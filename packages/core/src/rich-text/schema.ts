/**
 * Maps a Vandra `f.richText(...)` field onto the schema the Portable Text
 * libraries read. The Markdown converter and the Studio editor both take a
 * `@portabletext/schema` definition, so one mapping serves both.
 */
import {
  compileSchema,
  defineSchema,
  type FieldDefinition,
  type Schema as PortableTextSchema,
  type SchemaDefinition,
} from '@portabletext/schema'
import {
  DEFAULT_RICH_TEXT_DECORATORS,
  DEFAULT_RICH_TEXT_LISTS,
  DEFAULT_RICH_TEXT_STYLES,
} from '../portable-text.js'
import type { AnyField, FieldDef } from '../schema/fields.js'

/** Vandra field kinds collapse onto the five kinds the library schema knows. */
function toFieldDefinition(name: string, field: AnyField): FieldDefinition {
  switch (field.def.kind) {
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
      // object, union, reference, asset, json: opaque objects to the library.
      // Vandra validates their contents with its own schema.
      return { name, type: 'object' }
  }
}

function members(record: Record<string, AnyField> | undefined) {
  return Object.entries(record ?? {}).map(([name, member]) => ({
    name,
    fields: Object.entries((member.def.fields ?? {}) as Record<string, AnyField>).map(([fieldName, field]) =>
      toFieldDefinition(fieldName, field),
    ),
  }))
}

function richTextDef(field: AnyField | Readonly<FieldDef>): Readonly<FieldDef> {
  const def = 'def' in field ? field.def : field
  if (def.kind !== 'richText') throw new TypeError(`Expected a richText field, got ${def.kind}.`)
  return def
}

export function toPortableTextSchemaDefinition(field: AnyField | Readonly<FieldDef>): SchemaDefinition {
  const def = richTextDef(field)
  const styles: string[] = [...(def.styles ?? DEFAULT_RICH_TEXT_STYLES)]
  // Portable Text treats `normal` as the paragraph style. Every text block needs one.
  if (!styles.includes('normal')) styles.unshift('normal')
  return defineSchema({
    styles: styles.map((name) => ({ name })),
    lists: [...(def.lists ?? DEFAULT_RICH_TEXT_LISTS)].map((name) => ({ name })),
    decorators: [...(def.decorators ?? DEFAULT_RICH_TEXT_DECORATORS)].map((name) => ({ name })),
    annotations: members(def.annotations),
    blockObjects: members(def.blocks),
  })
}

const compiled = new WeakMap<Readonly<FieldDef>, PortableTextSchema>()

/** The compiled library schema for a rich text field. Compiled once per field. */
export function toPortableTextSchema(field: AnyField | Readonly<FieldDef>): PortableTextSchema {
  const def = richTextDef(field)
  let schema = compiled.get(def)
  if (!schema) {
    schema = compileSchema(toPortableTextSchemaDefinition(def))
    compiled.set(def, schema)
  }
  return schema
}
