/**
 * Applying patches and merging concurrent edits by expected values
 * (spec section 09, "Patches" and "Revisions and concurrent edits").
 *
 * Everything here is pure: it takes the current document and returns a new
 * one. Reading the document, validating the result against the schema and
 * issuing the `replace` belong to the `documents.patch` operation.
 */
import { generateKey, type StoredDocument } from '../document.js'
import { type Path, type PathSegment, VandraError } from '../errors.js'
import type { Patch, PatchStep } from '../patch.js'
import {
  formatPath,
  indexOfKey,
  isKeySegment,
  isPlainObject,
  lookupPath,
  type PathLookup,
  type PlainObject,
  valuesEqual,
} from './path.js'

export interface ApplyPatchOptions {
  /** Makes the `_key` for an inserted object that has none. Receives the keys already in that array. */
  generateKey?: (taken: Iterable<string>) => string
}

export type PatchConflictReason =
  /** The revision moved and this `set` or `unset` states no `expect`. */
  | 'no_expectation'
  /** The value at the path is no longer the expected one. */
  | 'changed'
  /** An array item the step names by key is gone. */
  | 'missing_item'
  /** An item with the inserted `_key` now exists and holds something else. */
  | 'duplicate_key'

export interface PatchConflict {
  /** Index of the step in the patch. */
  step: number
  /** The path that differs. For a missing item, the path to that item. */
  path: Path
  reason: PatchConflictReason
  /** What the writer expected. `null` means absent. Present for `changed`. */
  expected?: unknown
  /** What is there now. `null` means absent. Present for `changed` and `duplicate_key`. */
  actual?: unknown
}

/** The `details` of the `conflict` error thrown by `applyPatch`. */
export interface PatchConflictDetails extends Record<string, unknown> {
  id: string
  /** The revision the writer sent. Absent when the patch carried none and an `expect` did not hold. */
  ifRev?: string
  currentRev: string
  /** The current document, whole. */
  current: StoredDocument
  /** The paths that differ, one per conflict, in step order. */
  paths: Path[]
  conflicts: PatchConflict[]
}

export interface PatchOutcome<D extends StoredDocument = StoredDocument> {
  /**
   * The patched document. System fields are untouched, so `_rev` is still the
   * current revision: pass it as `ifRev` on the `replace` that stores this.
   */
  document: D
  /** True when the patch was applied on top of a newer revision than the writer saw. */
  merged: boolean
  /** False when every step was already in place and the document is unchanged. */
  changed: boolean
}

type StepName = 'set' | 'unset' | 'insert' | 'move' | 'remove'
const STEP_NAMES: readonly StepName[] = ['set', 'unset', 'insert', 'move', 'remove']

/** A problem that is the patch's own fault when the writer saw this revision, and a conflict when not. */
type Problem = Omit<PatchConflict, 'step'> & {
  message: string
  /** The reason given in a validation error, when it differs from the conflict reason. */
  fault?: string
  /** A stated `expect` that does not hold. Always a conflict, whatever the patch said about the revision. */
  unmet?: boolean
}

/**
 * What the patch says about the revision it was written against.
 * - `seen`: `ifRev` is the current revision. `expect` is not consulted.
 * - `moved`: `ifRev` is an older revision. Every `set` and `unset` needs an `expect` that holds.
 * - `unstated`: no `ifRev`. A step that carries `expect` is checked, the rest are last-writer-wins.
 */
type Mode = 'seen' | 'moved' | 'unstated'

interface Context {
  mode: Mode
  generateKey: (taken: Iterable<string>) => string
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Apply a patch to the current copy of its document, following the rules for
 * concurrent edits:
 *
 * 1. No `ifRev`: a step that carries `expect` is applied only if the
 *    expectation holds. A step without one is last-writer-wins.
 * 2. `ifRev` equals the current `_rev`: the steps are applied.
 * 3. Otherwise the steps are applied only if none of them overlaps what changed
 *    in between. Every `set` and `unset` must carry an `expect` that still
 *    holds, a `remove` that carries one must find the item as expected, and
 *    every item an `insert` or `move` names must still exist. A `remove` of
 *    an item that is gone counts as done.
 *
 * Throws a `conflict` error carrying `PatchConflictDetails` when an
 * expectation fails under rule 1 or when rule 3 fails, and a `validation`
 * error for a patch that could never apply.
 */
export function applyPatch<D extends StoredDocument>(
  current: D,
  patch: Patch,
  options: ApplyPatchOptions = {},
): PatchOutcome<D> {
  if (!isPlainObject(patch) || typeof patch.id !== 'string' || !Array.isArray(patch.patch)) {
    throw invalid('A patch needs an `id` and a `patch` list of steps.', [], 'malformed_patch')
  }
  if (patch.id !== current._id) {
    throw invalid(
      `The patch is for "${patch.id}" but the document is "${current._id}".`,
      ['_id'],
      'wrong_document',
    )
  }
  if (patch.ifRev !== undefined && typeof patch.ifRev !== 'string') {
    throw invalid('`ifRev` must be a revision string.', [], 'malformed_patch')
  }
  const mode: Mode = patch.ifRev === undefined ? 'unstated' : patch.ifRev === current._rev ? 'seen' : 'moved'
  const { document, conflicts, changed } = run(current, patch.patch, mode, options)
  if (conflicts.length > 0) {
    const details: PatchConflictDetails = {
      id: current._id,
      ...(patch.ifRev !== undefined ? { ifRev: patch.ifRev } : {}),
      currentRev: current._rev,
      current,
      paths: conflicts.map((conflict) => conflict.path),
      conflicts,
    }
    const list = (found: PatchConflict[]) => found.map((conflict) => formatPath(conflict.path)).join(', ')
    const unstated = conflicts.filter((conflict) => conflict.reason === 'no_expectation')
    const overlap = conflicts.filter((conflict) => conflict.reason !== 'no_expectation')
    // A step with no `expect` cannot be merged however little changed, which is not an overlap.
    const message =
      mode !== 'moved'
        ? `"${current._id}" does not hold what the patch expected at: ${list(conflicts)}.`
        : [
            `"${current._id}" was changed by someone else since revision ${patch.ifRev}`,
            overlap.length ? ` and the changes overlap at: ${list(overlap)}` : '',
            unstated.length
              ? `${overlap.length ? ';' : ','} the steps on ${list(unstated)} state no expected value (\`expect\`), so they cannot be merged onto it`
              : '',
            '. Read the document again and repeat the change.',
          ].join('')
    throw new VandraError('conflict', message, { path: conflicts[0]?.path ?? [], details })
  }
  return { document, merged: mode === 'moved', changed }
}

/**
 * Apply steps to a document with no revision check: what `applyPatch` does
 * when the writer saw the current revision. `expect` is not consulted.
 * Returns a new document and leaves the input untouched.
 */
export function applyPatchSteps<D extends Record<string, unknown>>(
  doc: D,
  steps: readonly PatchStep[],
  options: ApplyPatchOptions = {},
): D {
  return run(doc, steps, 'seen', options).document
}

/**
 * The conflicts a patch would meet on top of this document if the revision
 * had moved. Empty means it merges cleanly. Throws only for a malformed patch.
 */
export function findPatchConflicts(
  current: Record<string, unknown>,
  steps: readonly PatchStep[],
): PatchConflict[] {
  return run(current, steps, 'moved', {}).conflicts
}

// ---------------------------------------------------------------------------
// The step loop
// ---------------------------------------------------------------------------

function run<D extends Record<string, unknown>>(
  doc: D,
  steps: readonly PatchStep[],
  mode: Mode,
  options: ApplyPatchOptions,
): { document: D; conflicts: PatchConflict[]; changed: boolean } {
  if (!isPlainObject(doc)) throw new TypeError('applyPatch needs a document object.')
  if (!Array.isArray(steps)) throw invalid('`patch` must be a list of steps.', [], 'malformed_patch')
  // The shape of every step is checked before any is applied, so a malformed
  // patch is always a validation error and never half a conflict report.
  steps.forEach(checkStepShape)

  const context: Context = { mode, generateKey: options.generateKey ?? generateKey }
  const working = structuredClone(doc)
  const conflicts: PatchConflict[] = []
  let changed = false

  steps.forEach((step, index) => {
    // Each step sees the result of the ones before it, so a patch may insert
    // an item and then set a field inside it. A step that conflicts is left
    // out and the rest are still checked, so the error lists every overlap.
    const result = withStep(index, () => applyStep(working, step, context))
    if (result === true) changed = true
    else if (result !== false) {
      if (mode !== 'moved' && !result.unmet) {
        throw new VandraError('validation', result.message, {
          path: result.path,
          details: { step: index, reason: result.fault ?? result.reason },
        })
      }
      const { message: _message, fault: _fault, unmet: _unmet, ...conflict } = result
      conflicts.push({ step: index, ...conflict })
    }
  })

  return { document: conflicts.length > 0 ? doc : working, conflicts, changed }
}

/** Returns true when the document changed, false when the step was already in place, or the problem. */
function applyStep(doc: PlainObject, step: PatchStep, context: Context): boolean | Problem {
  if ('set' in step) return applySet(doc, step.set, context)
  if ('unset' in step) return applyUnset(doc, step.unset, context)
  if ('insert' in step) return applyInsert(doc, step.insert, context)
  if ('move' in step) return applyMove(doc, step.move)
  return applyRemove(doc, step.remove, context)
}

// ---------------------------------------------------------------------------
// set and unset
// ---------------------------------------------------------------------------

function applySet(
  doc: PlainObject,
  step: { path: Path; value: unknown; expect?: unknown },
  context: Context,
): boolean | Problem {
  const { path } = step
  const last = path[path.length - 1] as PathSegment
  const found = lookupPath(doc, path)
  const broken = brokenPath(found)
  if (broken) return broken

  let value = cleanValue(step.value, path, context)
  if (isKeySegment(last)) {
    // Replacing a whole array item. It keeps its key.
    if (!isPlainObject(value)) {
      throw invalid(`An array item addressed by key can only be set to an object.`, path, 'invalid_value')
    }
    if (value._key === undefined) value = { ...value, _key: last._key }
    else if (value._key !== last._key) {
      throw invalid(`The value's _key must be "${last._key}", the item it replaces.`, path, 'invalid_value')
    }
  }

  const actual = found.status === 'found' ? found.value : undefined
  // The same value is already there: both writers made the same change.
  if (valuesEqual(actual, value)) return false
  if (checksExpectation(step, context)) {
    const problem = checkExpectation(step, actual)
    if (problem) return problem
  }

  const parent = parentOf(doc, path, true)
  if (isKeySegment(last)) {
    const items = parent as unknown[]
    items[indexOfKey(items, last._key)] = value
  } else (parent as PlainObject)[last] = value
  return true
}

function applyUnset(
  doc: PlainObject,
  step: { path: Path; expect?: unknown },
  context: Context,
): boolean | Problem {
  const { path } = step
  const found = lookupPath(doc, path)
  // The field is gone already, or the item that held it is. Either way it is unset.
  if (found.status === 'absent' || found.status === 'missing_item') return false
  const broken = brokenPath(found)
  if (broken) return broken

  if (checksExpectation(step, context)) {
    const problem = checkExpectation(step, (found as { value: unknown }).value)
    if (problem) return problem
  }
  const parent = parentOf(doc, path, false) as PlainObject
  delete parent[path[path.length - 1] as string]
  return true
}

/** Whether this step's `expect` decides anything: always after the revision moved, and when stated with no `ifRev`. */
function checksExpectation(step: { expect?: unknown }, context: Context): boolean {
  return context.mode === 'moved' || (context.mode === 'unstated' && step.expect !== undefined)
}

function checkExpectation(step: { path: Path; expect?: unknown }, actual: unknown): Problem | undefined {
  const where = formatPath(step.path)
  if (step.expect === undefined) {
    return {
      path: step.path,
      reason: 'no_expectation',
      message: `The step on ${where} states no expected value, so it cannot be merged.`,
    }
  }
  const matches = step.expect === null ? actual === undefined : valuesEqual(step.expect, actual)
  if (matches) return undefined
  return {
    path: step.path,
    reason: 'changed',
    unmet: true,
    expected: step.expect,
    actual: actual === undefined ? null : actual,
    message: `${where} no longer holds the expected value.`,
  }
}

// ---------------------------------------------------------------------------
// insert, move and remove
// ---------------------------------------------------------------------------

function applyInsert(
  doc: PlainObject,
  step: { path: Path; value: unknown; before?: string; after?: string },
  context: Context,
): boolean | Problem {
  const { path } = step
  const anchor = step.before ?? step.after
  const found = lookupPath(doc, path)
  const broken = brokenPath(found)
  if (broken) return broken
  if (found.status === 'found' && !Array.isArray(found.value)) return notAnArray(path, found.value)
  const existing = found.status === 'found' ? (found.value as unknown[]) : []

  if (anchor !== undefined && indexOfKey(existing, anchor) < 0) return missingItem(path, anchor)

  let value = cleanValue(step.value, path, context)
  if (isPlainObject(value)) {
    if (value._key === undefined) {
      value = { ...value, _key: context.generateKey(keysOf(existing)) }
    } else if (typeof value._key !== 'string' || value._key === '') {
      throw invalid(`The _key of an item in ${formatPath(path)} must be a string.`, path, 'invalid_value')
    } else {
      const index = indexOfKey(existing, value._key as string)
      if (index >= 0) {
        const itemPath = [...path, { _key: value._key as string }]
        // Sent twice, or seen through a retry: the item is already in.
        if (context.mode === 'moved' && valuesEqual(existing[index], value)) return false
        return {
          path: itemPath,
          reason: 'duplicate_key',
          actual: existing[index],
          message: `${formatPath(path)} already has an item with _key "${String(value._key)}".`,
        }
      }
    }
  }

  // The array is only created once nothing can go wrong.
  const parent = parentOf(doc, path, true) as PlainObject
  const field = path[path.length - 1] as string
  if (!Array.isArray(parent[field])) parent[field] = []
  const items = parent[field] as unknown[]
  items.splice(positionFor(items, step), 0, value)
  return true
}

function applyMove(
  doc: PlainObject,
  step: { path: Path; key: string; before?: string; after?: string },
): boolean | Problem {
  const { path, key } = step
  const anchor = step.before ?? step.after
  const found = lookupPath(doc, path)
  const broken = brokenPath(found)
  if (broken) return broken
  if (found.status === 'absent') return missingItem(path, key)
  const items = (found as { value: unknown }).value
  if (!Array.isArray(items)) return notAnArray(path, items)

  const from = indexOfKey(items, key)
  if (from < 0) return missingItem(path, key)
  if (anchor !== undefined && indexOfKey(items, anchor) < 0) return missingItem(path, anchor)

  const [item] = items.splice(from, 1)
  const to = positionFor(items, step)
  items.splice(to, 0, item)
  return to !== from
}

function applyRemove(
  doc: PlainObject,
  step: { path: Path; key: string; expect?: unknown },
  context: Context,
): boolean | Problem {
  const found = lookupPath(doc, step.path)
  // No array, or no item that would hold it: the item is gone, which is what was asked.
  if (found.status === 'absent' || found.status === 'missing_item') return false
  const broken = brokenPath(found)
  if (broken) return broken
  const items = (found as { value: unknown }).value
  if (!Array.isArray(items)) return notAnArray(step.path, items)
  const index = indexOfKey(items, step.key)
  if (index < 0) return false
  // The writer said what it was taking out. If the item has changed since,
  // someone else's edit would go with it.
  if (step.expect !== undefined && context.mode !== 'seen' && !valuesEqual(step.expect, items[index])) {
    const path = [...step.path, { _key: step.key }]
    return {
      path,
      reason: 'changed',
      unmet: true,
      expected: step.expect,
      actual: items[index],
      message: `${formatPath(path)} is no longer the item the step expected to remove.`,
    }
  }
  items.splice(index, 1)
  return true
}

/** Where to put an item: before or after the anchor, or at the end. The anchor is known to exist. */
function positionFor(items: readonly unknown[], step: { before?: string; after?: string }): number {
  if (step.before !== undefined) return indexOfKey(items, step.before)
  if (step.after !== undefined) return indexOfKey(items, step.after) + 1
  return items.length
}

function keysOf(items: readonly unknown[]): string[] {
  const keys: string[] = []
  for (const item of items) if (isPlainObject(item) && typeof item._key === 'string') keys.push(item._key)
  return keys
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Turn a lookup that could not get through into a problem. `found` and `absent` are fine. */
function brokenPath(found: PathLookup): Problem | undefined {
  if (found.status === 'missing_item') {
    return {
      path: found.at,
      reason: 'missing_item',
      message: `There is no item at ${formatPath(found.at)}.`,
    }
  }
  if (found.status === 'mismatch') {
    return {
      path: found.at,
      reason: 'changed',
      fault: 'wrong_shape',
      message: `${formatPath(found.at)} is not ${found.wanted === 'array' ? 'an array' : 'an object'}, so the path cannot go through it.`,
    }
  }
  return undefined
}

function missingItem(arrayPath: Path, key: string): Problem {
  const path = [...arrayPath, { _key: key }]
  return { path, reason: 'missing_item', message: `There is no item at ${formatPath(path)}.` }
}

function notAnArray(path: Path, actual: unknown): Problem {
  return {
    path,
    reason: 'changed',
    fault: 'wrong_shape',
    actual,
    message: `${formatPath(path)} is not an array.`,
  }
}

/**
 * The object or array that holds the last segment of a path. The path is
 * known to be passable. With `create`, absent objects on the way are made.
 */
function parentOf(doc: PlainObject, path: Path, create: boolean): unknown {
  let node: unknown = doc
  for (const segment of path.slice(0, -1)) {
    if (isKeySegment(segment)) {
      const items = node as unknown[]
      node = items[indexOfKey(items, segment._key)]
    } else {
      const object = node as PlainObject
      if (!Object.hasOwn(object, segment) || object[segment] === undefined) {
        if (!create) return undefined
        object[segment] = {}
      }
      node = object[segment]
    }
  }
  return node
}

// ---------------------------------------------------------------------------
// Checking the patch itself
// ---------------------------------------------------------------------------

/** Errors about a step's value are raised deep inside it. This adds which step it was. */
function withStep<T>(index: number, body: () => T): T {
  try {
    return body()
  } catch (error) {
    if (!(error instanceof VandraError) || error.code !== 'validation') throw error
    throw new VandraError('validation', `Step ${index}: ${error.message}`, {
      path: error.path ?? [],
      details: { ...error.details, step: index },
    })
  }
}

function invalid(message: string, path: Path, reason: string, step?: number): VandraError {
  return new VandraError('validation', message, {
    path,
    details: step === undefined ? { reason } : { step, reason },
  })
}

function checkStepShape(step: unknown, index: number): void {
  const fail: (message: string, path: Path, reason: string) => never = (message, path, reason) => {
    throw invalid(`Step ${index}: ${message}`, path, reason, index)
  }
  if (!isPlainObject(step))
    fail('a step is an object with one of set, unset, insert, move or remove.', [], 'malformed_step')
  const names = Object.keys(step)
  const name = names[0] as StepName
  if (names.length !== 1 || !STEP_NAMES.includes(name)) {
    fail('a step is an object with one of set, unset, insert, move or remove.', [], 'malformed_step')
  }
  const body = step[name]
  if (!isPlainObject(body)) fail(`\`${name}\` needs an object.`, [], 'malformed_step')

  const path = body.path
  if (!Array.isArray(path) || path.length === 0) {
    fail(`\`${name}\` needs a path with at least one segment.`, [], 'invalid_path')
  }
  path.forEach((segment: unknown, at: number) => {
    const isName = typeof segment === 'string' && segment !== ''
    const isKey =
      isPlainObject(segment) &&
      Object.keys(segment).length === 1 &&
      typeof segment._key === 'string' &&
      segment._key !== ''
    if (!isName && !isKey)
      fail('a path holds field names and { _key } selectors.', path as Path, 'invalid_path')
    if (segment === '__proto__') fail('`__proto__` is not a field.', path as Path, 'invalid_path')
    if (at === 0 && !isName) fail('a path starts with a field name.', path as Path, 'invalid_path')
    if (at > 0 && isKey && !(typeof path[at - 1] === 'string')) {
      fail('a { _key } selector follows the name of an array field.', path as Path, 'invalid_path')
    }
  })
  const typed = path as Path
  const first = typed[0] as string
  const last = typed[typed.length - 1] as PathSegment
  if (first.startsWith('_')) {
    fail(`\`${first}\` is a system field and cannot be patched.`, typed, 'system_field')
  }
  if (last === '_key') fail('the _key of an item cannot be changed.', typed, 'system_field')

  if (name === 'set') {
    if (!Object.hasOwn(body, 'value') || body.value === undefined || body.value === null) {
      fail('`set` needs a value. To clear a field, use `unset`.', typed, 'invalid_value')
    }
  } else if (isKeySegment(last)) {
    fail(
      name === 'unset'
        ? 'an array item is taken out with `remove`, not `unset`.'
        : `the path of \`${name}\` ends at the array field, not at an item.`,
      typed,
      'invalid_path',
    )
  }

  if (name === 'insert' || name === 'move') {
    for (const side of ['before', 'after'] as const) {
      if (body[side] !== undefined && (typeof body[side] !== 'string' || body[side] === '')) {
        fail(`\`${side}\` is the _key of an item.`, typed, 'malformed_step')
      }
    }
    if (body.before !== undefined && body.after !== undefined) {
      fail(`\`${name}\` takes \`before\` or \`after\`, not both.`, typed, 'malformed_step')
    }
  }
  if (
    name === 'insert' &&
    (!Object.hasOwn(body, 'value') || body.value === undefined || body.value === null)
  ) {
    fail('`insert` needs a value.', typed, 'invalid_value')
  }
  if (name === 'move' || name === 'remove') {
    if (typeof body.key !== 'string' || body.key === '') {
      fail(`\`${name}\` needs the \`key\` of the item.`, typed, 'malformed_step')
    }
    if (name === 'remove' && body.expect !== undefined && !isPlainObject(body.expect)) {
      fail('`expect` on `remove` is the item as you last saw it.', typed, 'malformed_step')
    }
    if (name === 'move' && (body.before === body.key || body.after === body.key)) {
      fail('an item cannot be moved next to itself.', typed, 'malformed_step')
    }
  }
}

/**
 * A copy of a value that is safe to store: JSON only, no `null` anywhere, and
 * a unique `_key` on every object inside an array.
 */
function cleanValue(value: unknown, path: Path, context: Context): unknown {
  if (value === null) {
    throw invalid(`null is never stored. Leave the field out at ${formatPath(path)}.`, path, 'invalid_value')
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw invalid(`${formatPath(path)} is not a finite number.`, path, 'invalid_value')
    return value
  }
  if (Array.isArray(value)) {
    const taken = new Set<string>()
    for (const item of value) {
      if (!isPlainObject(item) || item._key === undefined) continue
      if (typeof item._key !== 'string' || item._key === '') {
        throw invalid(`A _key in ${formatPath(path)} is not a string.`, path, 'invalid_value')
      }
      if (taken.has(item._key)) {
        throw invalid(`${formatPath(path)} holds the _key "${item._key}" twice.`, path, 'invalid_value')
      }
      taken.add(item._key)
    }
    return value.map((item) => {
      if (!isPlainObject(item)) return cleanValue(item, path, context)
      let key = item._key as string | undefined
      if (key === undefined) {
        key = context.generateKey(taken)
        taken.add(key)
      }
      return { _key: key, ...(cleanValue(item, [...path, { _key: key }], context) as PlainObject) }
    })
  }
  if (isPlainObject(value)) {
    const out: PlainObject = {}
    for (const [name, item] of Object.entries(value)) {
      if (item === undefined) continue
      if (name === '__proto__') throw invalid('`__proto__` is not a field.', [...path, name], 'invalid_value')
      out[name] = cleanValue(item, [...path, name], context)
    }
    return out
  }
  throw invalid(`${formatPath(path)} is not a value that can be stored as JSON.`, path, 'invalid_value')
}
