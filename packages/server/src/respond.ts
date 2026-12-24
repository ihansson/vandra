/**
 * JSON responses and the error body. The wire format is the one
 * `@vandracms/client` reads: a success body is the operation's output as is, and
 * a failure body is `{ error: { code, message, path?, details? } }`.
 */
import { type ErrorCode, type ErrorShape, isVandraError, VandraError } from '@vandracms/core'

const STATUS: Record<ErrorCode, number> = {
  validation: 400,
  invalid_query: 400,
  invalid_schema: 500,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  already_exists: 409,
  unsupported: 501,
  internal: 500,
}

export function statusOf(code: ErrorCode): number {
  return STATUS[code] ?? 500
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(JSON.stringify(body), { ...init, headers })
}

/** An error the server raises itself, with a status that is not the code's usual one. */
export class HttpError extends VandraError {
  readonly status: number
  readonly headers: Record<string, string>
  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { headers?: Record<string, string>; details?: Record<string, unknown>; path?: string[] } = {},
  ) {
    super(code, message, {
      ...(options.details ? { details: options.details } : {}),
      ...(options.path ? { path: options.path } : {}),
    })
    this.status = status
    this.headers = options.headers ?? {}
  }
}

/**
 * The response for a thrown value. `onError` gets server faults only:
 * anything that is not a `VandraError`, and `VandraError`s answered with a
 * 5xx other than `unsupported`. A `VandraError` is shown as it is, since
 * core writes its messages for the caller. Anything else is an internal error
 * whose message stays in the log, because it may name files or hosts.
 */
export function errorResponse(error: unknown, onError: (error: unknown) => void): Response {
  if (isVandraError(error)) {
    const status = error instanceof HttpError ? error.status : statusOf(error.code)
    // A 501 `unsupported` is an expected answer, such as a client probing
    // for a feature this server does not have. Only real faults are reported.
    if (status >= 500 && error.code !== 'unsupported') onError(error)
    const shape: ErrorShape = error.toJSON()
    return json({ error: shape }, { status, headers: error instanceof HttpError ? error.headers : {} })
  }
  onError(error)
  return json(
    { error: { code: 'internal', message: 'The server failed to answer this request.' } },
    { status: 500 },
  )
}
