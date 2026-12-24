import { stableStringify } from '@vandracms/core'

/** Thrown by a conformance check that the store does not pass. */
export class ConformanceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConformanceError'
  }
}

export function fail(message: string): never {
  throw new ConformanceError(message)
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message)
}

function show(value: unknown): string {
  const text = value === undefined ? 'undefined' : stableStringify(value)
  return text.length > 300 ? `${text.slice(0, 300)}...` : text
}

/** Deep equality over JSON values. Keys holding `undefined` count as absent. */
export function equal(actual: unknown, expected: unknown, message: string): void {
  if (stableStringify(actual) !== stableStringify(expected))
    fail(`${message}\n  expected: ${show(expected)}\n  received: ${show(actual)}`)
}

/** Runs `fn` and returns whether it threw, so a check can accept a rejection. */
export async function rejects(fn: () => unknown): Promise<boolean> {
  try {
    await fn()
    return false
  } catch {
    return true
  }
}
