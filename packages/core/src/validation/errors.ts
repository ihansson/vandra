import { type Path, VandraError } from '../errors.js'
import type { IssuePath, ValidationIssue, ValidationResult } from './types.js'

function addressable(path: IssuePath): Path {
  const cut = path.findIndex((segment) => typeof segment === 'number')
  return (cut === -1 ? path : path.slice(0, cut)) as Path
}

function where(path: IssuePath): string {
  if (path.length === 0) return 'the document'
  return path
    .map((segment) =>
      typeof segment === 'number'
        ? `[${segment}]`
        : typeof segment === 'string'
          ? segment
          : `[_key=="${segment._key}"]`,
    )
    .join('.')
    .replaceAll('.[', '[')
}

/**
 * The structured `validation` error for a set of issues. `path` is the first
 * issue's path, cut before any position, since error paths address array
 * items by key. Every issue is in `details.issues`.
 */
export function validationError(issues: readonly ValidationIssue[]): VandraError {
  const first = issues[0]
  if (!first) return new VandraError('validation', 'Validation failed.')
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : ''
  return new VandraError('validation', `${where(first.path)}: ${first.message}${more}`, {
    path: addressable(first.path),
    details: { issues: issues.map((issue) => ({ ...issue })) },
  })
}

/** Throw the `validation` error when the result has issues. */
export function assertValid(result: ValidationResult): void {
  if (!result.ok) throw validationError(result.issues)
}
