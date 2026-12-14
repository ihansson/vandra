/**
 * The fewest patch steps between two versions of a keyed array. Rich text
 * uses it to turn a whole-field change (from Markdown) into block steps.
 * Nothing here knows about Markdown or needs a library.
 */
import type { Path } from '../errors.js'
import { valuesEqual } from '../patch/index.js'
import type { PatchStep } from '../patch.js'

interface Keyed {
  _key: string
}

/** Longest increasing subsequence of positions, used to find the fewest moves. */
function longestIncreasing(xs: readonly number[]): Set<number> {
  const tails: number[] = []
  const prev: number[] = new Array(xs.length).fill(-1)
  for (let i = 0; i < xs.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (xs[tails[mid]!]! < xs[i]!) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]!
    tails[lo] = i
  }
  const keep = new Set<number>()
  let k = tails.at(-1) ?? -1
  while (k >= 0) {
    keep.add(k)
    k = prev[k]!
  }
  return keep
}

/**
 * A minimal block-level patch from `before` to `after`, matching blocks by
 * `_key`: `remove` with `expect` for blocks that went, `set` with `expect` for blocks whose
 * content changed, `move` for kept blocks that changed order, and `insert`
 * for new ones. `path` is where the array sits in the document.
 */
export function diffBlocks(path: Path, before: readonly Keyed[], after: readonly Keyed[]): PatchStep[] {
  const steps: PatchStep[] = []
  const afterKeys = new Set(after.map((b) => b._key))
  const beforeByKey = new Map(before.map((b) => [b._key, b]))

  for (const b of before)
    if (!afterKeys.has(b._key)) steps.push({ remove: { path, key: b._key, expect: structuredClone(b) } })

  const kept = after.filter((b) => beforeByKey.has(b._key))
  const keptOrder = before.filter((b) => afterKeys.has(b._key)).map((b) => b._key)
  const inPlace = longestIncreasing(kept.map((b) => keptOrder.indexOf(b._key)))
  const firstKept = (except?: string) => before.find((b) => afterKeys.has(b._key) && b._key !== except)?._key

  // Walk the target order. Each kept block out of place is moved after its
  // predecessor, each new block is inserted after its predecessor.
  let prevKey: string | undefined
  let keptIndex = 0
  for (const b of after) {
    const old = beforeByKey.get(b._key)
    if (old) {
      if (!inPlace.has(keptIndex)) {
        const anchor = prevKey === undefined ? firstKept(b._key) : undefined
        steps.push({
          move: {
            path,
            key: b._key,
            ...(prevKey !== undefined ? { after: prevKey } : anchor !== undefined ? { before: anchor } : {}),
          },
        })
      }
      keptIndex++
      if (!valuesEqual(old, b))
        steps.push({
          set: { path: [...path, { _key: b._key }], value: structuredClone(b), expect: structuredClone(old) },
        })
    } else {
      const anchor = prevKey === undefined ? firstKept() : undefined
      steps.push({
        insert: {
          path,
          value: structuredClone(b),
          ...(prevKey !== undefined ? { after: prevKey } : anchor !== undefined ? { before: anchor } : {}),
        },
      })
    }
    prevKey = b._key
  }
  return steps
}
