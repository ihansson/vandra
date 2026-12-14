/**
 * The Studio's data layer. The Studio has no private API (spec section 02):
 * everything it does is a call to a registered operation by name. An adapter
 * carries those calls somewhere. `createCoreAdapter` runs them in-process on a
 * core instance. An HTTP adapter with the same shape arrives with the server.
 */
import { type Actor, type Core, type ErrorCode, type ErrorShape, LOCAL_ACTOR, type Path } from '@vandra/core'

export interface StudioAdapter {
  /**
   * Run one operation. Rejects with a `StudioError` (or anything shaped like
   * core's `ErrorShape`). The input is JSON, except for `assets.upload`, whose
   * `body` is the file.
   */
  call(operation: string, input: unknown): Promise<unknown>
  /**
   * Tells the Studio that content changed elsewhere. Returns the unsubscribe
   * function. Without it the Studio reads again when its window gets focus.
   */
  watch?(listener: () => void): () => void
}

/** An operation failure in the one error shape every surface uses. */
export class StudioError extends Error implements ErrorShape {
  readonly code: ErrorCode
  readonly path?: Path
  readonly details?: Record<string, unknown>

  constructor(shape: ErrorShape) {
    super(shape.message)
    this.name = 'StudioError'
    this.code = shape.code
    if (shape.path) this.path = shape.path
    if (shape.details) this.details = shape.details
  }
}

const isShape = (value: unknown): value is ErrorShape =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ErrorShape).code === 'string' &&
  typeof (value as ErrorShape).message === 'string'

/** Whatever was thrown, as a `StudioError`. */
export function toStudioError(error: unknown): StudioError {
  if (error instanceof StudioError) return error
  if (isShape(error)) {
    return new StudioError({
      code: error.code,
      message: error.message,
      ...(error.path ? { path: error.path } : {}),
      ...(error.details ? { details: error.details } : {}),
    })
  }
  return new StudioError({
    code: 'internal',
    message: error instanceof Error ? error.message : String(error),
  })
}

export interface CoreAdapterOptions {
  /** Who the Studio acts as. Defaults to core's local actor (spec section 03). */
  actor?: Actor
}

/** Run the Studio in-process on a core instance. Values cross as JSON, as they would over HTTP. */
export function createCoreAdapter(core: Core, options: CoreAdapterOptions = {}): StudioAdapter {
  const actor = options.actor ?? LOCAL_ACTOR
  const json = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T))
  const adapter: StudioAdapter = {
    async call(operation, input) {
      try {
        const run = core.call as (name: string, input: unknown, options: unknown) => Promise<unknown>
        // A file cannot be copied as JSON, and over HTTP it is not sent as JSON either.
        const sent = operation === 'assets.upload' ? input : json(input)
        return json(await run(operation, sent, { actor }))
      } catch (error) {
        throw toStudioError(error)
      }
    },
  }
  const { store } = core
  if (store.capabilities.watch && store.watch) {
    adapter.watch = (listener) => store.watch!(() => listener())
  }
  return adapter
}
