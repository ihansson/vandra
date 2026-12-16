/**
 * Where a command writes, and the errors it raises. Commands never touch
 * `process.stdout` directly, so `vandra mcp` can keep stdout for the protocol
 * and tests can read what was printed.
 */

export interface Io {
  /** Results: what a script piping the command would want. */
  out(text: string): void
  /** Progress, warnings and errors. */
  err(text: string): void
  readonly env: Record<string, string | undefined>
}

export const processIo: Io = {
  out: (text) => {
    process.stdout.write(`${text}\n`)
  },
  err: (text) => {
    process.stderr.write(`${text}\n`)
  },
  env: process.env,
}

/** A mistake in how the command was called. Exit code 2. */
export class UsageError extends Error {
  override readonly name = 'UsageError'
}

/** The command ran and found problems, which it has already printed. Exit code 1. */
export class Failed extends Error {
  override readonly name = 'Failed'
}

interface ErrorLike {
  code: string
  message: string
  details?: Record<string, unknown>
}

/**
 * A Vandra error, from any copy of core. The config is loaded separately from
 * the CLI, so `instanceof` is not reliable across them.
 */
export function isVandraErrorLike(value: unknown): value is ErrorLike {
  return (
    value instanceof Error &&
    typeof (value as Partial<ErrorLike>).code === 'string' &&
    typeof (value as { toJSON?: unknown }).toJSON === 'function'
  )
}

export function describeError(error: unknown): string {
  if (isVandraErrorLike(error)) return `${error.message} (${error.code})`
  if (error instanceof Error) return error.message
  return String(error)
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * A path for a message: `links[a1f3].label`, with a position as `[2]`.
 * Paths come from JSON too, so any segment is read defensively.
 */
export function describePath(path: readonly unknown[]): string {
  let out = ''
  for (const segment of path) {
    if (typeof segment === 'number') out += `[${segment}]`
    else if (segment && typeof segment === 'object' && '_key' in segment) out += `[${String(segment._key)}]`
    else out += out ? `.${String(segment)}` : String(segment)
  }
  return out
}
