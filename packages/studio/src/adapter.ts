/**
 * The Studio's data layer. The Studio has no private API (spec section 02):
 * everything it does is a call to a registered operation by name. An adapter
 * carries those calls somewhere. `createCoreAdapter` runs them in-process on a
 * core instance. An HTTP adapter with the same shape arrives with the server.
 */
import { type Actor, type Core, type ErrorCode, type ErrorShape, LOCAL_ACTOR, type Path } from '@vandra/core'

export interface AssetUpload {
  file: Blob
  filename: string
  /** Computed in the browser, so the server needs no image library (spec section 03). */
  width?: number
  height?: number
  lqip?: string
  alt?: string
}

export interface StudioAdapter {
  /** Run one operation. Rejects with a `StudioError` (or anything shaped like core's `ErrorShape`). */
  call(operation: string, input: unknown): Promise<unknown>
  /**
   * Send a binary to the asset store. Uploads are a streamed body, not JSON
   * (spec section 07), so they do not fit `call`. Absent when uploads are not
   * available, and the Studio then hides the upload control.
   */
  uploadAsset?(upload: AssetUpload): Promise<{ id: string }>
  /** Tells the Studio that content changed elsewhere. Returns the unsubscribe function. */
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
  return new StudioError({ code: 'internal', message: error instanceof Error ? error.message : String(error) })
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
        return json(await (core.call as (n: string, i: unknown, o: unknown) => Promise<unknown>)(operation, json(input), { actor }))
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
