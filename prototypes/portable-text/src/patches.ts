/**
 * Bridges between the Portable Text libraries and Vandra patches (spec 09).
 *
 * The editor emits `@portabletext/patches` patches: paths may hold array
 * indexes, inserts carry several items with a position, and typing produces
 * `diffMatchPatch` string diffs. Vandra patches address array items by `_key`
 * only, insert one item at a time, have no string diff step, and carry
 * `expect` so concurrent writes can merge. This module translates the first
 * into the second, and turns a whole-value change (from Markdown) into a
 * minimal block-level patch.
 */
import { applyAll, type Patch as EditorPatch, type PathSegment as EditorSegment } from '@portabletext/patches'
import type { PatchStep, Path, PathSegment } from '@vandra/core'

type Json = unknown
type Keyed = { _key: string }

const isKeyed = (v: unknown): v is Keyed =>
  typeof v === 'object' && v !== null && typeof (v as { _key?: unknown })._key === 'string'

/** Reads a Vandra path (field names and `{ _key }` selectors). `undefined` when absent. */
export function getAt(value: Json, path: Path): Json {
  let cur: Json = value
  for (const seg of path) {
    if (cur === undefined || cur === null) return undefined
    if (typeof seg === 'string') cur = (cur as Record<string, Json>)[seg]
    else cur = Array.isArray(cur) ? cur.find((item) => isKeyed(item) && item._key === seg._key) : undefined
  }
  return cur
}

const clone = <T>(v: T): T => structuredClone(v)

function setAt(root: Json, path: Path, value: Json): Json {
  if (path.length === 0) return value
  const [head, ...rest] = path as [PathSegment, ...PathSegment[]]
  if (typeof head === 'string') {
    const obj = { ...((root as Record<string, Json>) ?? {}) }
    const next = setAt(obj[head], rest, value)
    if (next === undefined) delete obj[head]
    else obj[head] = next
    return obj
  }
  const arr = [...((root as Json[]) ?? [])]
  const i = arr.findIndex((item) => isKeyed(item) && item._key === head._key)
  if (i < 0) throw new Error(`No item with _key ${head._key}`)
  const next = setAt(arr[i], rest, value)
  if (next === undefined) arr.splice(i, 1)
  else arr[i] = next
  return arr
}

function indexOfKey(arr: Json[], key: string) {
  const i = arr.findIndex((item) => isKeyed(item) && item._key === key)
  if (i < 0) throw new Error(`No item with _key ${key}`)
  return i
}

/**
 * Applies Vandra patch steps. Core has no apply yet in M0, so this is a
 * minimal reference used to check the translations below. It ignores
 * `expect`, which is a concurrency check, not part of the result.
 */
export function applySteps<T>(value: T, steps: PatchStep[]): T {
  let root: Json = clone(value)
  for (const step of steps) {
    if ('set' in step) root = setAt(root, step.set.path, clone(step.set.value))
    else if ('unset' in step) root = setAt(root, step.unset.path, undefined)
    else if ('insert' in step) {
      const { path, value: item, before, after } = step.insert
      const arr = [...((getAt(root, path) as Json[] | undefined) ?? [])]
      const at =
        before !== undefined
          ? indexOfKey(arr, before)
          : after !== undefined
            ? indexOfKey(arr, after) + 1
            : arr.length
      arr.splice(at, 0, clone(item))
      root = setAt(root, path, arr)
    } else if ('remove' in step) {
      const arr = (getAt(root, step.remove.path) as Json[] | undefined) ?? []
      root = setAt(
        root,
        step.remove.path,
        arr.filter((item) => !(isKeyed(item) && item._key === step.remove.key)),
      )
    } else if ('move' in step) {
      const { path, key, before, after } = step.move
      const arr = [...((getAt(root, path) as Json[] | undefined) ?? [])]
      const [item] = arr.splice(indexOfKey(arr, key), 1)
      const at =
        before !== undefined
          ? indexOfKey(arr, before)
          : after !== undefined
            ? indexOfKey(arr, after) + 1
            : arr.length
      arr.splice(at, 0, item)
      root = setAt(root, path, arr)
    }
  }
  return root as T
}

/** Resolves an editor path against the current value, turning indexes into `{ _key }`. */
function toKeyedPath(value: Json, path: EditorSegment[]): Path {
  const out: Path = []
  let cur: Json = value
  for (const seg of path) {
    if (typeof seg === 'string') {
      out.push(seg)
      cur = (cur as Record<string, Json> | undefined)?.[seg]
      continue
    }
    if (Array.isArray(seg))
      throw new Error('Range path segments are not used by the editor and are not supported')
    const arr = (cur as Json[] | undefined) ?? []
    const item = typeof seg === 'number' ? arr[seg] : arr.find((i) => isKeyed(i) && i._key === seg._key)
    if (!isKeyed(item)) throw new Error(`Array item at ${JSON.stringify(seg)} has no _key`)
    out.push({ _key: item._key })
    cur = item
  }
  return out
}

/** `expect` for a path: the current value, or `null` for "absent" (spec 09). */
const expectAt = (value: Json, path: Path) => {
  const v = getAt(value, path)
  return v === undefined ? null : clone(v)
}

/**
 * Translates the patches of one editor `mutation` event into Vandra steps.
 * `before` is the field's value before the event. Every `set` and `unset`
 * carries `expect`, as the spec says the Studio always does.
 */
export function fromEditorPatches(before: Json[] | undefined, patches: EditorPatch[]): PatchStep[] {
  const steps: PatchStep[] = []
  let state: Json = before ?? []
  for (const patch of patches) {
    // Paths are relative to the field. The editor uses `[]` for the field
    // itself, for example `setIfMissing([])` on an empty field.
    if (patch.type === 'insert') {
      const ref = patch.path.at(-1)
      const arrPath = toKeyedPath(state, patch.path.slice(0, -1))
      const arr = (getAt(state, arrPath) as Json[] | undefined) ?? []
      const refItem =
        typeof ref === 'number'
          ? arr.at(ref)
          : arr.find((i) => isKeyed(i) && isKeyed(ref) && i._key === ref._key)
      const items = (patch.items as unknown[]).filter(isKeyed)
      if (items.length !== patch.items.length) throw new Error('Inserted items must carry _key')
      // An index one past the end, or an empty array, means "append".
      const refKey = isKeyed(refItem) ? refItem._key : undefined
      let anchor: { before?: string; after?: string } =
        refKey === undefined ? {} : patch.position === 'after' ? { after: refKey } : { before: refKey }
      for (const item of items) {
        steps.push({ insert: { path: arrPath, value: clone(item), ...anchor } })
        anchor = { after: item._key }
      }
      if (patch.position === 'replace' && refKey !== undefined)
        steps.push({ remove: { path: arrPath, key: refKey } })
    } else {
      const path = toKeyedPath(state, patch.path)
      const next = applyAll(state, [patch])
      // A `set` carries its value. Read the others back from the patched
      // state, except that a `set` of `_key` renames the item the path
      // addresses, so the path no longer leads anywhere afterwards.
      const value = patch.type === 'set' ? patch.value : getAt(next, path)
      if (patch.type === 'unset') {
        const last = path.at(-1)
        if (last !== undefined && typeof last !== 'string') {
          steps.push({ remove: { path: path.slice(0, -1), key: last._key } })
        } else {
          steps.push({ unset: { path, expect: expectAt(state, path) } })
        }
      } else if (patch.type === 'setIfMissing' && getAt(state, path) !== undefined) {
        // Already present: nothing to do.
      } else {
        // set, setIfMissing, diffMatchPatch, inc and dec all become a set of
        // the resulting value. A string diff becomes a set of the whole span
        // text: Vandra has no text-merge step, so two people typing in the
        // same span at once conflict instead of merging.
        steps.push({ set: { path, value: clone(value), expect: expectAt(state, path) } })
      }
      state = next
      continue
    }
    state = applyAll(state, [patch])
  }
  return steps
}

/** Longest increasing subsequence of positions, used to find the fewest moves. */
function lis(xs: number[]): Set<number> {
  const tails: number[] = []
  const prev: number[] = new Array(xs.length).fill(-1)
  for (let i = 0; i < xs.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((xs[tails[mid] as number] as number) < (xs[i] as number)) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1] as number
    tails[lo] = i
  }
  const keep = new Set<number>()
  let k = tails.at(-1) ?? -1
  while (k >= 0) {
    keep.add(k)
    k = prev[k] as number
  }
  return keep
}

const stable = (v: Json): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  )

/**
 * A minimal block-level patch from `before` to `after`, matching blocks by
 * `_key`: `remove` for blocks that went, `set` (with `expect`) for blocks
 * whose content changed, `move` for kept blocks that changed order, and
 * `insert` for new ones. `fieldPath` is where the rich text field sits.
 */
export function diffBlocks(fieldPath: Path, before: Keyed[], after: Keyed[]): PatchStep[] {
  const steps: PatchStep[] = []
  const afterKeys = new Set(after.map((b) => b._key))
  const beforeByKey = new Map(before.map((b) => [b._key, b]))

  for (const b of before) if (!afterKeys.has(b._key)) steps.push({ remove: { path: fieldPath, key: b._key } })

  const kept = after.filter((b) => beforeByKey.has(b._key))
  const keptOrder = before.filter((b) => afterKeys.has(b._key)).map((b) => b._key)
  const positions = kept.map((b) => keptOrder.indexOf(b._key))
  const inPlace = lis(positions)

  // Walk the target order. Each kept block out of place is moved after its
  // predecessor, each new block is inserted after its predecessor.
  let prevKey: string | undefined
  let keptIndex = 0
  for (const b of after) {
    const old = beforeByKey.get(b._key)
    const anchor = prevKey === undefined ? {} : { after: prevKey }
    if (old) {
      if (!inPlace.has(keptIndex)) {
        const first = prevKey === undefined ? { before: firstRemaining(before, afterKeys, b._key) } : anchor
        steps.push({ move: { path: fieldPath, key: b._key, ...first } })
      }
      keptIndex++
      if (stable(old) !== stable(b)) {
        steps.push({ set: { path: [...fieldPath, { _key: b._key }], value: clone(b), expect: clone(old) } })
      }
    } else {
      const first = prevKey === undefined ? beforeFirst(before, afterKeys) : anchor
      steps.push({ insert: { path: fieldPath, value: clone(b), ...first } })
    }
    prevKey = b._key
  }
  return steps
}

/** Anchor for something placed at the very start: before the first kept block, or append to an empty field. */
function beforeFirst(before: Keyed[], afterKeys: Set<string>): { before?: string } {
  const first = before.find((b) => afterKeys.has(b._key))
  return first ? { before: first._key } : {}
}

function firstRemaining(before: Keyed[], afterKeys: Set<string>, self: string): string | undefined {
  return before.find((b) => afterKeys.has(b._key) && b._key !== self)?._key
}
