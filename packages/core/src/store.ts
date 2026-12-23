/**
 * The connector interfaces (spec section 06): document stores and asset stores.
 *
 * A store deals in whole documents. Patches, conflict rules, validation and
 * access rules are applied by core, which then issues `replace` with `ifRev`.
 * A store never needs to understand the schema.
 */
import type { Perspective, StoredDocument } from './document.js'
import type { ErrorCode } from './errors.js'
import type { PatchStep } from './patch.js'
import type { AggregateRow, Query } from './query/form.js'
import type { AnySchema } from './schema/schema.js'

export const STORE_API_VERSION = 1

export interface StoreCapabilities {
  /** Filters, sorts and pages inside the store through `query`. */
  query: boolean
  /** Multi-document writes are atomic. */
  transactions: boolean
  /** Keeps separate draft and published copies. Without it every write is live. */
  drafts: boolean
  history: boolean
  search: boolean
  /** Reports changes through `watch`. */
  watch: boolean
  /** Has a cheap `version` token that changes on any write. */
  version: boolean
  /** Safe to write from several processes at once. */
  concurrentWriters: boolean
  /**
   * Answers a query with `aggregate` through `query`, returning `groups`.
   * Optional: without it core asks `query` for the matching documents and
   * groups them itself.
   */
  aggregate?: boolean
}

export const NO_CAPABILITIES: StoreCapabilities = Object.freeze({
  query: false,
  transactions: false,
  drafts: false,
  history: false,
  search: false,
  watch: false,
  version: false,
  concurrentWriters: false,
})

export interface ReadOptions {
  /**
   * Which copy to read. This is exact: `draft` returns only draft copies. The
   * overlay that a draft-perspective query shows (the draft where one exists,
   * else the published copy) is assembled by core, except in `query`, where
   * the store applies it. Stores without drafts hold `published` only.
   */
  perspective?: Perspective
}

export interface WriteOptions {
  /** The actor id, for stores that record history. Core has already set `_updatedBy`. */
  actor?: string
  /** The operation name, for history and commit messages. */
  operation?: string
  /** The patches that produced these mutations, by document id, for history. */
  patches?: Record<string, PatchStep[]>
  /**
   * `false` leaves this write out of history, for records a plugin keeps for
   * itself, such as a queue. Defaults to `true`.
   */
  history?: boolean
}

/**
 * One change to one copy of one document.
 *
 * The store assigns `_rev` on `create` and `replace`, ignoring any `_rev` on
 * the incoming document, and returns it in the result. `ifRev` makes the
 * change conditional on the revision of the copy being written.
 */
export type Mutation =
  | { op: 'create'; doc: StoredDocument; perspective: Perspective }
  | { op: 'replace'; doc: StoredDocument; perspective: Perspective; ifRev?: string }
  | { op: 'delete'; id: string; perspective: Perspective; ifRev?: string }

export type MutationResult =
  | { ok: true; id: string; perspective: Perspective; rev?: string }
  | {
      ok: false
      id: string
      perspective: Perspective
      /**
       * `already_exists` for a `create` over an existing copy, `not_found` for
       * a `replace` or `delete` of a missing one, `conflict` when `ifRev` does
       * not match.
       */
      code: Extract<ErrorCode, 'already_exists' | 'not_found' | 'conflict' | 'internal'>
      message: string
      /** The revision currently stored, when the failure is a conflict. */
      currentRev?: string
    }

export interface WriteResult {
  /** True when every mutation was applied. */
  ok: boolean
  /**
   * One entry per attempted mutation, in order, ending at the first failure.
   * With `transactions`, a failure means nothing was applied, including the
   * entries reported as ok before it. Without, the mutations before the
   * failure were applied. Mutations after a failure are never attempted.
   */
  results: MutationResult[]
}

/** Returned by `query` for a query the store cannot translate. Core then answers it. */
export const Unsupported: unique symbol = Symbol.for('vandra.unsupported')
export type Unsupported = typeof Unsupported

/**
 * The answer to a pushed-down query: the matching documents, whole. The store
 * applies `from`, `where`, `orderBy`, paging, `perspective` and `locale`. Core
 * applies `select`, resolves references and assets, and shapes the rows.
 *
 * In the draft perspective the filter may carry `_status` at its top level,
 * and nowhere else. It is not a stored field. `_status: 'draft'` keeps the
 * documents that have a draft copy, and `_status: 'published'` those that
 * have none. A store that cannot apply it answers `Unsupported`.
 *
 * Core only names types the filter fits. A read rule that is a filter arrives
 * merged into `where`, guarded by `_type` when several types are queried, so
 * a filter may name a field that only another type in `from` has. For a
 * document-localised type, `locale` picks the versions first and `where` is
 * applied to what was picked.
 */
export interface StoreQueryResult {
  documents: StoredDocument[]
  /** Required when the query asked for `count`. */
  count?: number
  cursor?: string
  /**
   * Capability `aggregate`: the answer to a query with `aggregate`, ordered
   * and paged, with `documents` empty. Without it core answers the query.
   */
  groups?: AggregateRow[]
}

export interface HistoryEntry {
  id: string
  rev: string
  actor: string
  time: string
  operation: string
  patch?: PatchStep[]
  /** The document at this revision, when the store can provide it. */
  doc?: StoredDocument
}

export interface SearchOptions {
  types?: string[]
  perspective?: Perspective
  locale?: string
  limit?: number
  cursor?: string
}

export interface SearchResult {
  hits: Array<{ id: string; score?: number }>
  cursor?: string
}

export type Unsubscribe = () => void

export interface DocumentStore {
  readonly name: string
  readonly apiVersion: typeof STORE_API_VERSION
  readonly capabilities: StoreCapabilities

  /** The documents with these ids, in the same order, `null` for each one missing. */
  get(ids: string[], opts?: ReadOptions): Promise<Array<StoredDocument | null>>
  /** Every document of a type, or of all types when `type` is `null`. */
  list(type: string | null, opts?: ReadOptions): AsyncIterable<StoredDocument>
  write(mutations: Mutation[], opts?: WriteOptions): Promise<WriteResult>

  /** Capability `query`. */
  query?(q: Query): Promise<StoreQueryResult | Unsupported>
  /** Capability `history`. Newest first. */
  history?(id: string): AsyncIterable<HistoryEntry>
  /** Capability `search`. */
  search?(term: string, opts: SearchOptions): Promise<SearchResult>
  /** Capability `watch`. */
  watch?(onChange: (ids: string[]) => void): Unsubscribe
  /** Capability `version`. */
  version?(): Promise<string>
  /**
   * Optional, no capability. Every document, in exactly this perspective, that
   * holds a reference to `id` anywhere inside it. A store that keeps reference
   * edges answers this without core listing its documents.
   */
  referencing?(id: string, opts?: ReadOptions): Promise<StoredDocument[]>
  /**
   * Optional. Core calls this once, before any query, with the schema it
   * runs on. A store that translates queries needs it to know what a filter
   * on a field means. A store must work without the call, answering
   * `Unsupported` where it cannot tell.
   */
  bind?(context: StoreContext): void
  /**
   * Problems with the store's own folders or tables, such as two files with
   * one id. Optional. `system.check` reports them.
   */
  check?(): Promise<StoreProblem[]>
  /** Release connections, locks and watchers. */
  close?(): Promise<void>
}

export interface StoreContext {
  schema: AnySchema
}

export interface StoreProblem {
  kind: string
  message: string
  id?: string
  files?: string[]
}

// ---------------------------------------------------------------------------
// Asset stores
// ---------------------------------------------------------------------------

export interface AssetMeta {
  mimeType: string
  size: number
  filename?: string
  /** The file's content hash, as `sha256:<hex>`. Core passes it to `signedUploadUrl`. */
  hash?: string
}

/** Where and how a browser uploads a file straight to the asset store. */
export interface SignedUpload {
  url: string
  method: 'PUT' | 'POST'
  /** Headers the upload request must carry, such as the content type and a checksum. */
  headers: Record<string, string>
  /** When the URL stops working, as an ISO time. */
  expiresAt?: string
}

export interface AssetStoreCapabilities {
  signedUpload?: boolean
  signedRead?: boolean
  /**
   * `put` keeps a file private, and `publish` makes it public at `url`. Core
   * publishes a file with its asset document and unpublishes it with the
   * document. Until then `url` does not serve it, so core hands out the
   * server's `GET /v1/assets/:id` route instead, when it knows one.
   */
  staging?: boolean
}

export interface AssetStore {
  readonly name: string
  readonly capabilities: AssetStoreCapabilities
  /** Keys are derived from the content hash, so putting the same key twice is a no-op. */
  put(key: string, body: ReadableStream<Uint8Array> | Uint8Array, meta: AssetMeta): Promise<void>
  get(key: string): Promise<ReadableStream<Uint8Array> | null>
  delete(key: string): Promise<void>
  /** Asynchronous so that a private bucket can return a signed, expiring URL. */
  url(key: string, opts?: { expiresIn?: number }): Promise<string>
  /**
   * Capability `signedUpload`: a request the browser sends to put the file
   * under `key` directly. The file is unpublished, as after `put`. The URL
   * should accept only a body of `meta.size` bytes whose SHA-256 is
   * `meta.hash`, where the service can enforce that, because the key is
   * the hash and core does not read the file back to check it.
   */
  signedUploadUrl?(key: string, meta: AssetMeta): Promise<SignedUpload>
  /**
   * The size of a stored file, or `null` when the key holds none. Optional:
   * core uses it to confirm a direct upload without fetching the file.
   */
  stat?(key: string): Promise<{ size: number } | null>
  /** Capability `staging`: make a file that `put` kept private public at `url`. Repeating it is harmless. */
  publish?(key: string): Promise<void>
  /** Capability `staging`: make a public file private again. Repeating it is harmless. */
  unpublish?(key: string): Promise<void>
  /**
   * Capability `staging`, optional: whether the file is public at `url`, as
   * opposed to kept private by `put`. `vandra check` uses it to find a
   * published asset whose file was never made public.
   */
  isPublished?(key: string): Promise<boolean>
  /**
   * Every key the store holds, in no set order. Optional: `vandra check`
   * uses it to find files that no asset document points at.
   */
  keys?(): AsyncIterable<string>
}

/** The asset store key for a file: its content hash plus the original extension. */
export function assetKey(hash: string, filename?: string): string {
  const digest = hash.replace(/^sha256:/, '')
  const ext = filename?.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase()
  return ext ? `${digest}.${ext}` : digest
}
