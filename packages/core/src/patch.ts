/**
 * Patches (spec section 09): small steps on paths inside one document.
 * Array items are addressed by `_key`, never by position.
 */
import type { Path } from './errors.js'

/**
 * `expect` is the value the writer believes it is replacing, or for `remove`
 * the item it believes it is taking out. `null` means "this field was
 * absent". Leaving it out means no expectation is stated.
 */
export type PatchStep =
  | { set: { path: Path; value: unknown; expect?: unknown } }
  | { unset: { path: Path; expect?: unknown } }
  | { insert: { path: Path; value: unknown; before?: string; after?: string } }
  | { move: { path: Path; key: string; before?: string; after?: string } }
  | { remove: { path: Path; key: string; expect?: unknown } }

export interface Patch {
  id: string
  /** The revision the writer last saw. Without it a step is last-writer-wins unless it carries `expect`. */
  ifRev?: string
  patch: PatchStep[]
}
