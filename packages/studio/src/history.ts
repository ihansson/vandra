/**
 * What the history and conflict screens show: the differences between two
 * copies of a document, field by field, and words for operations and
 * actors. No React here.
 */
import type { FieldManifest, PatchStep, Path, PathSegment, SchemaManifest } from '@vandracms/core'
import { fieldLabel, findType, humanize, pathKey } from './model.js'
import { englishStrings, type StudioStringKey, type Translate, translator } from './strings/index.js'

const english = translator(englishStrings)

export interface Difference {
  /** Where the copies differ. Array items are addressed by `_key`. */
  path: Path
  /** `undefined` means absent in that copy. */
  before: unknown
  after: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const keyOf = (item: unknown) =>
  isObject(item) && typeof item._key === 'string' ? (item._key as string) : undefined

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The differences between two copies of a document, at the deepest path that
 * still says something on its own: a field, an object's field, or a keyed
 * array item. System fields (`_rev`, `_updatedAt` and the like) are left out
 * at the top level. A keyed array whose items were only reordered is one
 * difference on the array.
 */
export function diffDocuments(before: unknown, after: unknown): Difference[] {
  const out: Difference[] = []
  walk(before, after, [], out, true)
  return out
}

function walk(before: unknown, after: unknown, path: Path, out: Difference[], top = false): void {
  if (same(before, after)) return
  if (isObject(before) && isObject(after)) {
    const names = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const name of names) {
      if (top && name.startsWith('_')) continue
      walk(before[name], after[name], [...path, name], out)
    }
    return
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const beforeKeys = before.map(keyOf)
    const afterKeys = after.map(keyOf)
    const keyed = [...beforeKeys, ...afterKeys].every((key) => key !== undefined)
    if (keyed) {
      const common = beforeKeys.filter((key) => afterKeys.includes(key))
      const order = afterKeys.filter((key) => beforeKeys.includes(key))
      if (!same(common, order)) {
        out.push({ path, before, after })
        return
      }
      const byKey = (items: unknown[]) => new Map(items.map((item) => [keyOf(item) as string, item]))
      const was = byKey(before)
      const now = byKey(after)
      for (const key of new Set([...beforeKeys, ...afterKeys] as string[]))
        walk(was.get(key), now.get(key), [...path, { _key: key }], out)
      return
    }
  }
  out.push({ path, before, after })
}

/** The path a step writes to, for a step on an array item the path of that item. */
export function stepPath(step: PatchStep): Path {
  if ('set' in step) return step.set.path
  if ('unset' in step) return step.unset.path
  if ('insert' in step) return step.insert.path
  if ('move' in step) return [...step.move.path, { _key: step.move.key }]
  return [...step.remove.path, { _key: step.remove.key }]
}

/** Whether one path is the other or lies inside it. */
export function overlaps(a: Path, b: Path): boolean {
  const left = pathKey(a)
  const right = pathKey(b)
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

export interface HistoryRow {
  rev: string
  actor: string
  time: string
  operation: string
  document?: Record<string, unknown> & { _type: string }
}

/**
 * The entries of `documents.history` as the timeline shows them. One
 * operation can write more than one copy: a publish removes the draft and
 * writes the published copy, and a store records both. Entries next to each
 * other with the same operation, actor and time are one row, the one that
 * kept content (see `sameWrite`).
 */
/**
 * Two entries of one operation: the same time, or, when only one of them kept
 * content, up to a second apart, since a store may stamp the two writes of a
 * publish a millisecond apart.
 */
function sameWrite(a: HistoryRow, b: HistoryRow): boolean {
  if (a.time === b.time) return true
  if (!a.document === !b.document) return false
  return Math.abs(Date.parse(String(a.time)) - Date.parse(String(b.time))) <= 1000
}

export function timeline<E extends HistoryRow>(entries: readonly E[]): E[] {
  const rows: E[] = []
  for (const entry of entries) {
    const last = rows[rows.length - 1]
    if (last && last.operation === entry.operation && last.actor === entry.actor && sameWrite(last, entry)) {
      if (!last.document && entry.document) rows[rows.length - 1] = entry
      continue
    }
    rows.push(entry)
  }
  return rows
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const OPERATIONS: Record<string, StudioStringKey> = {
  'documents.create': 'history.op.create',
  'documents.createTranslation': 'history.op.translate',
  'documents.patch': 'history.op.edit',
  'documents.patchMany': 'history.op.edit',
  'documents.replace': 'history.op.replace',
  'documents.publish': 'history.op.publish',
  'documents.unpublish': 'history.op.unpublish',
  'documents.discardDraft': 'history.op.discard',
  'documents.delete': 'history.op.delete',
  'documents.restore': 'history.op.restore',
  'assets.upload': 'history.op.upload',
}

/**
 * What an operation did, in words, for one line of the timeline. A plugin's
 * operation is its name in words, unless the strings have
 * `history.op.<operation>`, such as `history.op.shop.syncPrices`.
 */
export function operationLabel(name: string, t: Translate = english, has?: (key: string) => boolean): string {
  const key = OPERATIONS[name]
  if (key) return t(key)
  if (has?.(`history.op.${name}`)) return t(`history.op.${name}` as StudioStringKey)
  const [, verb = name] = name.split('.')
  return humanize(verb)
}

/** A path as a person reads it: "Blocks › Hero › Heading". */
export function pathLabel(
  manifest: SchemaManifest,
  type: string,
  path: Path,
  doc?: unknown,
  t: Translate = english,
): string {
  const words: string[] = []
  let value: unknown = doc
  let fields: Record<string, FieldManifest> | undefined = findType(manifest, type)?.fields
  let field: FieldManifest | undefined
  for (const segment of path as PathSegment[]) {
    if (typeof segment === 'object') {
      const item = Array.isArray(value) ? value.find((entry) => keyOf(entry) === segment._key) : undefined
      value = item
      const member = isObject(item) && typeof item._type === 'string' ? item._type : undefined
      words.push(
        member && member !== 'block'
          ? humanize(member)
          : member === 'block'
            ? t('richText.style.normal')
            : t('field.block.item'),
      )
      const of = field?.of
      field = of?.kind === 'union' && member ? of.members?.[member] : of
      fields = field?.fields
      continue
    }
    const name = String(segment)
    if (field?.localized && !fields?.[name] && manifest.locales.includes(name)) {
      words.push(name)
      value = isObject(value) ? value[name] : undefined
      continue
    }
    field = fields?.[name]
    words.push(field ? fieldLabel(name, field) : humanize(name))
    value = isObject(value) ? value[name] : undefined
    fields = field?.fields
  }
  return words.join(' › ') || t('history.wholeDocument')
}

/** A short text for a value on either side of a difference. */
export function describeValue(value: unknown, t: Translate = english): string {
  if (value === undefined || value === null || value === '') return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const text = plainBlocks(value)
    if (text !== undefined) return text || '—'
    if (value.every((item) => typeof item !== 'object')) return value.join(', ')
    return t('history.items', { count: value.length })
  }
  if (isObject(value)) {
    if (typeof value._ref === 'string') return `→ ${value._ref}`
    if (value._type === 'block') return plainBlocks([value]) ?? ''
    const parts = Object.entries(value)
      .filter(([name]) => !name.startsWith('_'))
      .map(([name, entry]) => `${humanize(name)}: ${describeValue(entry, t)}`)
    return parts.join('; ') || '—'
  }
  return JSON.stringify(value)
}

/** Rich text as plain paragraphs, or `undefined` when the list is not rich text. */
function plainBlocks(items: unknown[]): string | undefined {
  if (items.length === 0 || !items.every((item) => isObject(item) && typeof item._type === 'string'))
    return undefined
  if (!items.some((item) => (item as Record<string, unknown>)._type === 'block')) return undefined
  return items
    .map((item) => {
      const block = item as Record<string, unknown>
      if (block._type !== 'block') return `[${humanize(String(block._type))}]`
      const children = Array.isArray(block.children) ? block.children : []
      return children.map((child) => (isObject(child) ? String(child.text ?? '') : '')).join('')
    })
    .join('\n')
}

export interface ActorProfileLike {
  id: string
  name?: string
}

/**
 * The name to show for an actor id. `self` is who the Studio runs as. An
 * agent acting for a person (`local:ada:mcp`) is shown as that person's
 * agent.
 */
export function actorLabel(
  id: string,
  profiles: ReadonlyMap<string, ActorProfileLike>,
  self?: ActorProfileLike,
  t: Translate = english,
): string {
  const named = profiles.get(id)?.name ?? (self && id === self.id ? self.name : undefined)
  if (named) return named
  if (id.endsWith(':mcp')) {
    const owner = id.slice(0, -':mcp'.length)
    return t('history.agentOf', { name: actorLabel(owner, profiles, self, t) })
  }
  if (id === 'system' || id.startsWith('system:')) return 'Vandra'
  return id
}
