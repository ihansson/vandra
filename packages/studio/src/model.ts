/**
 * Reading the schema manifest and building patch steps. No React here, so it
 * is all testable in Node.
 */
import {
  applyPatchSteps,
  type FieldManifest,
  generateKey,
  getAtPath,
  type PatchStep,
  type Path,
  type PathSegment,
  type SchemaManifest,
  type TypeManifest,
  type ValidationIssue,
} from '@vandracms/core'

import { englishStrings, type Translate, translator } from './strings/index.js'

export const ASSET_TYPE = 'vandra.asset'

const english = translator(englishStrings)

/** `heroImage` and `hero_image` become "Hero image". */
export function humanize(name: string): string {
  const words = name
    .replace(/^vandra\./, '')
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function fieldLabel(name: string, field: FieldManifest): string {
  const title = field.studio?.title
  return typeof title === 'string' && title ? title : humanize(name)
}

export function typeLabel(type: TypeManifest): string {
  // `studio.title` names the title field, so a label has its own hint.
  const label = type.studio?.label
  return typeof label === 'string' && label ? label : humanize(type.name)
}

/**
 * A type's label for a message: `type` as the schema writes it, and
 * `typeLower` lowered, as English writes it inside a sentence.
 */
export function typeValues(type: TypeManifest): { type: string; typeLower: string } {
  const label = typeLabel(type)
  return { type: label, typeLower: label.toLowerCase() }
}

export function findType(manifest: SchemaManifest, name: string): TypeManifest | undefined {
  return manifest.types.find((type) => type.name === name)
}

/**
 * The field shown as a document's title: the `studio.title` hint, else a
 * field named like a title, else the first string field. A singleton
 * skips the last guess: its type's label names it better than whatever
 * string field happens to come first.
 */
export function titleField(type: TypeManifest): string | undefined {
  const hint = type.studio?.title
  if (typeof hint === 'string' && type.fields[hint]) return hint
  for (const name of ['title', 'name', 'label', 'heading', 'filename'])
    if (type.fields[name]?.kind === 'string') return name
  if (type.singleton) return undefined
  return Object.entries(type.fields).find(([, field]) => field.kind === 'string')?.[0]
}

function plainText(value: unknown, manifest?: SchemaManifest): string | undefined {
  if (typeof value === 'string') return value || undefined
  if (typeof value === 'number') return String(value)
  // A field localised per field holds one value per locale.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const map = value as Record<string, unknown>
    const preferred = manifest?.defaultLocale ? map[manifest.defaultLocale] : undefined
    for (const candidate of [preferred, ...Object.values(map)])
      if (typeof candidate === 'string' && candidate) return candidate
  }
  return undefined
}

export function documentTitle(
  manifest: SchemaManifest,
  doc: Record<string, unknown> | null | undefined,
  t: Translate = english,
): string {
  if (!doc) return t('document.missing')
  const type = findType(manifest, String(doc._type))
  const name = type ? titleField(type) : undefined
  const text = name ? plainText(doc[name], manifest) : undefined
  // A singleton is the one document of its type, so the type names it.
  return text ?? (type?.singleton ? typeLabel(type) : t('document.untitled'))
}

/** A one-line summary of an object or block, for collapsed list items. */
export function summarize(value: unknown, manifest?: SchemaManifest): string {
  if (!value || typeof value !== 'object') return plainText(value) ?? ''
  for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
    if (name.startsWith('_')) continue
    const text = plainText(entry, manifest)
    if (text) return text.length > 80 ? `${text.slice(0, 80)}…` : text
  }
  return ''
}

// ---------------------------------------------------------------------------
// Paths and issues
// ---------------------------------------------------------------------------

export function pathKey(path: ReadonlyArray<PathSegment | number>): string {
  return path
    .map((segment) => (typeof segment === 'object' ? `[${segment._key}]` : String(segment)))
    .join('/')
}

/** Issues by the key of their path, so an input can find its own. */
export type IssueIndex = Map<string, ValidationIssue[]>

export function indexIssues(issues: readonly ValidationIssue[]): IssueIndex {
  const index: IssueIndex = new Map()
  for (const issue of issues) {
    const key = pathKey(issue.path)
    index.set(key, [...(index.get(key) ?? []), issue])
  }
  return index
}

/** Issues exactly at `path`. */
export function issuesAt(index: IssueIndex, path: Path): ValidationIssue[] {
  return index.get(pathKey(path)) ?? []
}

/** How many issues sit at or under `path`. */
export function issuesUnder(index: IssueIndex, path: Path): number {
  const prefix = pathKey(path)
  let count = 0
  for (const [key, list] of index) if (key === prefix || key.startsWith(`${prefix}/`)) count += list.length
  return count
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const isEmpty = (value: unknown) => value === undefined || value === null || value === ''

/**
 * The step that puts `value` at `path`, or removes the field when the value
 * is empty. Every step carries `expect`, read from the document as the editor
 * sees it, so that it merges with other people's changes (spec section 09).
 */
export function setStep(doc: unknown, path: Path, value: unknown): PatchStep[] {
  const current = getAtPath(doc, path)
  const expect = current === undefined ? null : structuredClone(current)
  if (isEmpty(value)) return current === undefined ? [] : [{ unset: { path, expect } }]
  return [{ set: { path, value, expect } }]
}

/**
 * Rewrite what each step expects from `doc`, the document as last saved plus
 * the changes made since. An input that keeps its own copy of a value, as the
 * rich text editor does, never sees what the server added on saving, such as
 * a default computed there. Its own idea of "before" would then not match the
 * stored value once someone else has saved too.
 */
export function expectFrom<T extends Record<string, unknown>>(
  doc: T,
  steps: readonly PatchStep[],
  /** Keep what a step expects when the document holds something else there, not just something more. */
  keepOwn = false,
): PatchStep[] {
  let current = doc
  const seen = (path: Path) => {
    const value = getAtPath(current, path)
    return value === undefined ? undefined : structuredClone(value)
  }
  const expected = (own: unknown, path: Path) => {
    const value = seen(path) ?? null
    return keepOwn && own !== undefined && !covers(value, own) ? own : value
  }
  const out: PatchStep[] = []
  for (const step of steps) {
    let next: PatchStep = step
    if ('set' in step) next = { set: { ...step.set, expect: expected(step.set.expect, step.set.path) } }
    else if ('unset' in step)
      next = { unset: { ...step.unset, expect: expected(step.unset.expect, step.unset.path) } }
    else if ('remove' in step) {
      const item = seen([...step.remove.path, { _key: step.remove.key }])
      // An item this document never had keeps what the input saw.
      if (item !== undefined)
        next = {
          remove: {
            ...step.remove,
            expect: expected(step.remove.expect, [...step.remove.path, { _key: step.remove.key }]),
          },
        }
    }
    out.push(next)
    try {
      current = applyPatchSteps(current, [next])
    } catch {
      // The session reports a step that cannot apply. The rest keep what they have.
      return [...out, ...steps.slice(out.length)]
    }
  }
  return out
}

/**
 * Whether `stored` is `seen`, perhaps with more filled in: the server adds
 * defaults on saving, which an input with its own copy has not seen. Anything
 * else that differs was written by someone else.
 */
export function covers(stored: unknown, seen: unknown): boolean {
  if (Array.isArray(seen))
    return (
      Array.isArray(stored) &&
      stored.length === seen.length &&
      seen.every((item, index) => covers(stored[index], item))
    )
  if (seen !== null && typeof seen === 'object')
    return (
      stored !== null &&
      typeof stored === 'object' &&
      !Array.isArray(stored) &&
      Object.entries(seen).every(
        ([name, value]) => value === undefined || covers((stored as Record<string, unknown>)[name], value),
      )
    )
  return stored === seen
}

/** Give every object inside an array a fresh `_key`, at any depth. For duplicating items. */
export function rekey<T>(value: T, top = true): T {
  if (Array.isArray(value)) {
    const taken = new Set<string>()
    return value.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item
      const copy = rekey(item as Record<string, unknown>, false)
      const key = generateKey(taken)
      taken.add(key)
      return { ...copy, _key: key }
    }) as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [name, entry] of Object.entries(value))
      out[name] = name === '_key' && top ? entry : rekey(entry, false)
    return out as T
  }
  return value
}

type Keyed = { _key: string }
const keysOf = (items: readonly unknown[]) =>
  items
    .filter((item): item is Keyed => !!item && typeof (item as Keyed)._key === 'string')
    .map((item) => item._key)

/**
 * Append an object to the array at `path`, or put it after the item with
 * `after`, or before the item with `before`.
 */
export function insertStep(
  doc: unknown,
  path: Path,
  value: Record<string, unknown>,
  after?: string,
  before?: string,
): PatchStep[] {
  const existing = getAtPath(doc, path)
  const taken = Array.isArray(existing) ? keysOf(existing) : []
  const item = { ...value, _key: typeof value._key === 'string' ? value._key : generateKey(taken) }
  const at = after !== undefined ? { after } : before !== undefined ? { before } : {}
  return [{ insert: { path, value: item, ...at } }]
}

/**
 * Move the item with `key` so that it ends up at `index` among the items.
 * Empty when it is there already. A drag drops an item anywhere this way.
 */
export function moveToStep(doc: unknown, path: Path, key: string, index: number): PatchStep[] {
  const existing = getAtPath(doc, path)
  if (!Array.isArray(existing)) return []
  const keys = keysOf(existing)
  const from = keys.indexOf(key)
  if (from < 0) return []
  const others = keys.filter((other) => other !== key)
  const to = Math.min(Math.max(Math.round(index), 0), others.length)
  if (to === from) return []
  const next = others[to]
  return [
    {
      move: {
        path,
        key,
        ...(next !== undefined ? { before: next } : { after: others[others.length - 1] as string }),
      },
    },
  ]
}

/** Move the item with `key` one place up or down. Empty when it is already at the edge. */
export function moveStep(doc: unknown, path: Path, key: string, direction: -1 | 1): PatchStep[] {
  const existing = getAtPath(doc, path)
  if (!Array.isArray(existing)) return []
  const keys = keysOf(existing)
  const neighbour = keys[keys.indexOf(key) + direction]
  if (neighbour === undefined || !keys.includes(key)) return []
  return [{ move: { path, key, ...(direction < 0 ? { before: neighbour } : { after: neighbour }) } }]
}

const samePath = (a: Path, b: Path) => pathKey(a) === pathKey(b)

/**
 * Fold a run of steps into fewer: consecutive writes to one path become one
 * step that keeps the first `expect` and the last value. Typing a sentence is
 * then one `set`, not one per keystroke.
 */
export function squashSteps(steps: readonly PatchStep[]): PatchStep[] {
  const out: PatchStep[] = []
  for (const step of steps) {
    const previous = out[out.length - 1]
    const prevWrite =
      previous && ('set' in previous ? previous.set : 'unset' in previous ? previous.unset : undefined)
    const write = 'set' in step ? step.set : 'unset' in step ? step.unset : undefined
    if (prevWrite && write && samePath(prevWrite.path, write.path)) {
      const expect = prevWrite.expect
      out[out.length - 1] =
        'set' in step
          ? { set: { path: write.path, value: step.set.value, ...(expect !== undefined ? { expect } : {}) } }
          : { unset: { path: write.path, ...(expect !== undefined ? { expect } : {}) } }
      continue
    }
    out.push(step)
  }
  return out
}

/** Put steps that are relative to a field under that field's path. */
export function prefixSteps(prefix: Path, steps: readonly PatchStep[]): PatchStep[] {
  return steps.map((step) => {
    const [op, args] = Object.entries(step)[0] as [string, { path: Path }]
    return { [op]: { ...args, path: [...prefix, ...args.path] } } as PatchStep
  })
}

/** The user fields of a document, as `documents.create` takes them. */
export function userFields(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(doc)) if (!name.startsWith('_')) out[name] = value
  return out
}

/** The issues under `prefix`, with paths made relative to it. For a form that edits one nested value on its own. */
export function issuesWithin(index: IssueIndex, prefix: Path): IssueIndex {
  const start = `${pathKey(prefix)}/`
  const out: IssueIndex = new Map()
  for (const [key, list] of index) if (key.startsWith(start)) out.set(key.slice(start.length), list)
  return out
}
