/**
 * The names of core's own operations, with no code attached, so a browser
 * bundle (the client, the Studio) can list them without carrying the
 * operations themselves. A type check below and a test keep it equal to
 * `builtinOperations`, so a new built-in operation is added here and nowhere
 * else.
 */
import type { BuiltinName } from './builtin.js'

export const CORE_OPERATIONS = [
  'schema.get',
  'system.capabilities',
  'system.info',
  'system.permissions',
  'system.check',
  'actors.resolve',
  'documents.query',
  'documents.get',
  'documents.create',
  'documents.createTranslation',
  'documents.translations',
  'documents.patch',
  'documents.patchMany',
  'documents.validate',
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
] as const satisfies readonly BuiltinName[]

/** A built-in operation missing from `CORE_OPERATIONS` fails to compile here. */
type Missing = Exclude<BuiltinName, (typeof CORE_OPERATIONS)[number]>
const complete: [Missing] extends [never] ? true : Missing = true
void complete

/** The built-in operations under one prefix, without it: `operationsIn('assets')` is `['upload', ...]`. */
export function operationsIn(prefix: string): string[] {
  return CORE_OPERATIONS.filter((name) => name.startsWith(`${prefix}.`)).map((name) =>
    name.slice(prefix.length + 1),
  )
}
