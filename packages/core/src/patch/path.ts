/**
 * Reading documents by path, and the value comparison that expected values use.
 */
import type { Path, PathSegment } from '../errors.js'

export type PlainObject = Record<string, unknown>

export function isPlainObject(value: unknown): value is PlainObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isKeySegment(segment: PathSegment): segment is { _key: string } {
  return typeof segment !== 'string'
}

/** The position of the item with this `_key`, or -1. */
export function indexOfKey(items: readonly unknown[], key: string): number {
  return items.findIndex((item) => isPlainObject(item) && item._key === key)
}

export type PathLookup =
  /** The path leads to a value. */
  | { status: 'found'; value: unknown }
  /** Everything named by key exists, but the field at the end, or one on the way, has no value. */
  | { status: 'absent' }
  /** An array item named by `{ _key }` does not exist. `at` is the path to that item. */
  | { status: 'missing_item'; at: Path }
  /** The path passes through a value of the wrong shape, such as a field of a string. `at` leads to it. */
  | { status: 'mismatch'; at: Path; wanted: 'object' | 'array' }

/** Follow a path and say exactly how far it got. Never throws and never changes anything. */
export function lookupPath(doc: unknown, path: Path): PathLookup {
  let node: unknown = doc
  for (let i = 0; i < path.length; i++) {
    const segment = path[i] as PathSegment
    if (node === undefined) {
      // A field on the way is absent. A selector further down names an item that cannot exist.
      const selector = path.findIndex((later, at) => at >= i && isKeySegment(later))
      return selector < 0 ? { status: 'absent' } : { status: 'missing_item', at: path.slice(0, selector + 1) }
    }
    if (isKeySegment(segment)) {
      if (!Array.isArray(node)) return { status: 'mismatch', at: path.slice(0, i), wanted: 'array' }
      const index = indexOfKey(node, segment._key)
      if (index < 0) return { status: 'missing_item', at: path.slice(0, i + 1) }
      node = node[index]
    } else {
      if (!isPlainObject(node)) return { status: 'mismatch', at: path.slice(0, i), wanted: 'object' }
      node = Object.hasOwn(node, segment) ? node[segment] : undefined
    }
  }
  return node === undefined ? { status: 'absent' } : { status: 'found', value: node }
}

/** The value at a path, or `undefined` when there is none. */
export function getAtPath(doc: unknown, path: Path): unknown {
  const found = lookupPath(doc, path)
  return found.status === 'found' ? found.value : undefined
}

/**
 * Whether two stored values are the same. Object keys may come in any order,
 * array order matters, and a property holding `undefined` counts as not there.
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => valuesEqual(item, b[index]))
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined)
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined)
    if (aKeys.length !== bKeys.length) return false
    return aKeys.every((key) => Object.hasOwn(b, key) && valuesEqual(a[key], b[key]))
  }
  return false
}

/** `blocks[a1f3].heading`, for messages only. Paths themselves are never parsed from strings. */
export function formatPath(path: Path): string {
  let out = ''
  for (const segment of path) {
    if (isKeySegment(segment)) out += `[${segment._key}]`
    else out += out ? `.${segment}` : segment
  }
  return out || '(document)'
}
