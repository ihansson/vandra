/**
 * Typed calls for the operations the Studio uses. This list is the whole of
 * what the Studio asks of a server: a test checks that every name is a
 * registered operation (spec sections 01 and 02).
 *
 * `documents.preview` is there only when the config has preview settings,
 * and the two direct-upload steps only when the asset store signs uploads.
 * The Studio asks, and an `unsupported` answer means "not here".
 */
import { type BuiltinInput, type BuiltinOutput, CORE_OPERATIONS } from '@vandra/core'
import type { StudioAdapter } from './adapter.js'

export const STUDIO_OPERATIONS = [
  'schema.get',
  'system.capabilities',
  'system.info',
  'documents.query',
  'documents.get',
  'documents.create',
  'documents.createTranslation',
  'documents.patch',
  'documents.publish',
  'documents.unpublish',
  'documents.discardDraft',
  'documents.delete',
  'documents.history',
  'documents.restore',
  'documents.usedBy',
  'documents.preview',
  'assets.upload',
  'assets.requestUpload',
  'assets.completeUpload',
  'assets.get',
] as const

/**
 * Operations the Studio uses when the server has them, and does without
 * otherwise. `actors.resolve` turns actor ids into names for history (spec
 * section 03). Until core registers it the Studio shows ids. The Studio asks
 * for it once, and an unknown-operation answer means "not here".
 */
export const OPTIONAL_OPERATIONS = ['actors.resolve'] as const

export type OptionalOperation = (typeof OPTIONAL_OPERATIONS)[number]

export type StudioOperation = (typeof STUDIO_OPERATIONS)[number]

/** Any built-in operation. */
export type CoreOperation = (typeof CORE_OPERATIONS)[number]

/**
 * What the Studio and its plugins call: every built-in operation, typed, and
 * `call` for a plugin's own operations, such as `authToken.list`. Plugin views
 * and tools get the same object as the Studio.
 */
export type StudioApi = {
  [N in CoreOperation]: (input: BuiltinInput<N>) => Promise<BuiltinOutput<N>>
} & {
  /** A plugin's operation, or one known only at run time. */
  call(name: string, input?: unknown): Promise<unknown>
}

export function createApi(adapter: StudioAdapter): StudioApi {
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const name of CORE_OPERATIONS) api[name] = (input) => adapter.call(name, input)
  // A plugin operation named `call` cannot exist: operation names have a prefix and a dot.
  api.call = (name, input) => adapter.call(String(name), input ?? {})
  return api as unknown as StudioApi
}
