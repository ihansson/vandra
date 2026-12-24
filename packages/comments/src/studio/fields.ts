/**
 * Fields in words: the places in a document a thread can be about, for the
 * view's "On" choice, and a path's label, such as "Body, item 2, Caption".
 */
import type { FieldManifest, Path, TypeManifest } from '@vandracms/core'
import { pathKey } from '../text.js'
import type { Say } from './strings.js'

/** `heroImage` becomes "Hero image", as the Studio writes a field's name. */
export function humanize(name: string): string {
  const words = name
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function fieldLabel(name: string, field: FieldManifest | undefined): string {
  const title = field?.studio?.title
  return typeof title === 'string' && title ? title : humanize(name)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A path in words, following the schema where it can and the document's
 * values for an item's place in its list. Unknown names are written as they are.
 */
export function pathLabel(type: TypeManifest, doc: unknown, path: Path, say: Say): string {
  const parts: string[] = []
  let fields: Record<string, FieldManifest> | undefined = type.fields
  let field: FieldManifest | undefined
  let value: unknown = doc
  for (const segment of path) {
    if (typeof segment === 'string') {
      const next: FieldManifest | undefined =
        fields?.[segment] ??
        (field?.kind === 'union' && isRecord(value) && typeof value._type === 'string'
          ? field.members?.[value._type]?.fields?.[segment]
          : undefined)
      parts.push(
        next ? fieldLabel(segment, next) : field?.localized ? segment.toUpperCase() : humanize(segment),
      )
      field = next ?? field
      fields = next?.fields
      value = isRecord(value) ? value[segment] : undefined
      continue
    }
    const items = Array.isArray(value) ? value : []
    const at = items.findIndex((item) => isRecord(item) && item._key === segment._key)
    parts.push(say('comments.on.item', { number: at >= 0 ? at + 1 : '?' }))
    value = items[at]
    field = field?.kind === 'array' ? field.of : undefined
    fields = field?.fields
  }
  return parts.join(', ')
}

export interface FieldChoice {
  key: string
  path: Path
  label: string
}

const MAX_CHOICES = 300
const MAX_DEPTH = 6

/**
 * Every field a thread can be about, in form order: top-level fields,
 * fields inside objects, and each item of a list with its own fields.
 */
export function fieldChoices(type: TypeManifest, doc: unknown, say: Say): FieldChoice[] {
  const found: FieldChoice[] = []
  const add = (path: Path, label: string) => {
    if (found.length < MAX_CHOICES) found.push({ key: pathKey(path), path, label })
  }
  const walk = (
    fields: Record<string, FieldManifest>,
    value: unknown,
    path: Path,
    prefix: string,
    depth: number,
  ) => {
    for (const [name, field] of Object.entries(fields)) {
      if (found.length >= MAX_CHOICES) return
      const here = [...path, name]
      const label = prefix ? `${prefix}, ${fieldLabel(name, field)}` : fieldLabel(name, field)
      add(here, label)
      if (depth >= MAX_DEPTH) continue
      const inner = isRecord(value) ? value[name] : undefined
      if (field.kind === 'object' && field.fields) walk(field.fields, inner, here, label, depth + 1)
      if (field.kind === 'array' && Array.isArray(inner))
        inner.forEach((item, index) => {
          if (!isRecord(item) || typeof item._key !== 'string') return
          const itemPath: Path = [...here, { _key: item._key }]
          const itemLabel = `${label}, ${say('comments.on.item', { number: index + 1 })}`
          add(itemPath, itemLabel)
          const of = field.of
          const member =
            of?.kind === 'union' && typeof item._type === 'string' ? of.members?.[item._type] : of
          if (member?.fields) walk(member.fields, item, itemPath, itemLabel, depth + 1)
        })
    }
  }
  walk(type.fields, doc, [], '', 0)
  return found
}
