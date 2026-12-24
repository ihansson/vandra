/**
 * The Studio's data layer. The Studio has no private API (spec section 02):
 * everything it does is a call to a registered operation by name. An adapter
 * carries those calls somewhere. `createCoreAdapter` runs them in-process on a
 * core instance. An HTTP adapter with the same shape arrives with the server.
 */
import {
  type Actor,
  type Core,
  type ErrorCode,
  type ErrorShape,
  LOCAL_ACTOR,
  type Path,
} from '@vandracms/core'

export interface StudioAdapter {
  /**
   * Run one operation. Rejects with a `StudioError` (or anything shaped like
   * core's `ErrorShape`). The input is JSON, except for `assets.upload`, whose
   * `body` is the file.
   */
  call(operation: string, input: unknown): Promise<unknown>
  /**
   * Tells the Studio that content changed, with the ids of the documents
   * when they are known. Returns the unsubscribe function. Without it the
   * Studio reads again when its window gets focus.
   */
  watch?(listener: (change: StudioChange) => void): () => void
  /**
   * Send a file straight to the asset store, to the request that
   * `assets.requestUpload` handed out. Without it the Studio uploads through
   * `assets.upload`. Rejects when the asset store does not take the file.
   */
  transfer?(request: UploadRequest, file: Blob): Promise<void>
  /**
   * The address of a login's `start` route, which is relative to where the
   * server is mounted. Without it the route is used as it is.
   */
  loginUrl?(start: string): string
  /**
   * Send a POST to a login's logout route, relative like `loginUrl`. Resolves
   * whether it answered with success. Without it the Studio offers no Sign out.
   */
  logout?(path: string): Promise<boolean>
}

/**
 * Content changed. `ids` names the documents, when known; without it
 * anything may have changed, as after the change feed was down a while.
 */
export interface StudioChange {
  ids?: string[]
}

/** Where and how to send a file for a direct upload, from `assets.requestUpload`. */
export interface UploadRequest {
  url: string
  method: 'PUT' | 'POST'
  headers: Record<string, string>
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
  /**
   * Carries a direct upload in-process, for an asset store whose signed
   * upload URLs mean something only to the caller, such as a test's.
   */
  transfer?: StudioAdapter['transfer']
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
  if (options.transfer) adapter.transfer = options.transfer
  // Core hears about its own writes and, on a store that can watch, everyone else's. On one that
  // cannot, writes made elsewhere would be missed, so the Studio keeps looking on focus instead.
  if (core.store.capabilities.watch && core.store.watch) {
    adapter.watch = (listener) => core.changes((ids) => listener({ ids: [...ids] }))
  }
  return adapter
}
