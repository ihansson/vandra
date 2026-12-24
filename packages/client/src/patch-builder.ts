/**
 * The runtime half of `PatchBuilder`: it only collects steps. The types in
 * `types.ts` do the checking, and the server validates every step again.
 */
import type { AnySchema, Path } from '@vandracms/core'
import type { PatchBuilder } from './types.js'

type Position = { before?: string; after?: string }
type Step = Record<string, Record<string, unknown>>

function expectOf(options?: { expect?: unknown }): { expect?: unknown } {
  return options && options.expect !== undefined ? { expect: options.expect } : {}
}

export function patchBuilder(): PatchBuilder<AnySchema, never> {
  const steps: Step[] = []
  const builder = {
    steps,
    set: (field: string, value: unknown, options?: { expect?: unknown }) =>
      builder.setIn([field], value, options),
    unset: (field: string, options?: { expect?: unknown }) => builder.unsetIn([field], options),
    insert: (field: string, value: unknown, position?: Position) =>
      builder.insertIn([field], value, position),
    move: (field: string, key: string, position: Position) => builder.moveIn([field], key, position),
    remove: (field: string, key: string, options?: { expect?: unknown }) =>
      builder.removeIn([field], key, options),
    setIn(path: Path, value: unknown, options?: { expect?: unknown }) {
      steps.push({ set: { path: [...path], value, ...expectOf(options) } })
      return builder
    },
    unsetIn(path: Path, options?: { expect?: unknown }) {
      steps.push({ unset: { path: [...path], ...expectOf(options) } })
      return builder
    },
    insertIn(path: Path, value: unknown, position: Position = {}) {
      steps.push({ insert: { path: [...path], value, ...position } })
      return builder
    },
    moveIn(path: Path, key: string, position: Position) {
      steps.push({ move: { path: [...path], key, ...position } })
      return builder
    },
    removeIn(path: Path, key: string, options?: { expect?: unknown }) {
      steps.push({ remove: { path: [...path], key, ...expectOf(options) } })
      return builder
    },
  }
  return builder as unknown as PatchBuilder<AnySchema, never>
}
