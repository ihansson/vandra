/**
 * The one structured error shape used on every surface (spec section 02).
 */
export type ErrorCode =
  | 'validation'
  | 'invalid_schema'
  | 'invalid_query'
  | 'conflict'
  | 'not_found'
  | 'already_exists'
  | 'unauthenticated'
  | 'forbidden'
  | 'unsupported'
  | 'internal'

/** A location inside a document or an input: field names and `{ _key }` selectors. */
export type PathSegment = string | { _key: string }
export type Path = PathSegment[]

export interface ErrorShape {
  code: ErrorCode
  message: string
  path?: Path
  details?: Record<string, unknown>
}

export class VandraError extends Error implements ErrorShape {
  readonly code: ErrorCode
  readonly path?: Path
  readonly details?: Record<string, unknown>

  constructor(
    code: ErrorCode,
    message: string,
    extra: { path?: Path; details?: Record<string, unknown> } = {},
  ) {
    super(message)
    this.name = 'VandraError'
    this.code = code
    if (extra.path) this.path = extra.path
    if (extra.details) this.details = extra.details
  }

  toJSON(): ErrorShape {
    return {
      code: this.code,
      message: this.message,
      ...(this.path ? { path: this.path } : {}),
      ...(this.details ? { details: this.details } : {}),
    }
  }
}

export function isVandraError(value: unknown): value is VandraError {
  return value instanceof VandraError
}
