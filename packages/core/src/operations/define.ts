/**
 * Operations (spec section 02): named functions with a typed input, a typed
 * output and a required permission. Every surface is generated from them.
 */
import type { AssetUrlResolver } from '../asset-urls.js'
import type { Actor, ActorProfile, StoredDocument } from '../document.js'
import type { ExecuteOptions, QueryEngine } from '../engine/index.js'
import { VandraError } from '../errors.js'
import type { AnySchema } from '../schema/schema.js'
import type { AssetStore, DocumentStore, Mutation, StoreCapabilities, WriteOptions } from '../store.js'
import type { ValidationLookups } from '../validation/index.js'
import type { ActorAccess } from './access.js'
import type { UploadOptions } from './assets.js'
import type { AnyInput, Infer } from './input.js'
import type { Preview } from './preview.js'
import type { OperationRegistry } from './registry.js'

/**
 * Dot-separated segments of letters and digits, each starting with a letter.
 * No underscores, so that the MCP tool name maps back without ambiguity.
 */
export const OPERATION_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/

/** The MCP tool name for an operation: each dot becomes an underscore. */
export function toolName(operation: string): string {
  return operation.replaceAll('.', '_')
}

/** The operation name for an MCP tool name. */
export function operationName(tool: string): string {
  return tool.replaceAll('_', '.')
}

export type DocumentEventType =
  'document.created' | 'document.updated' | 'document.published' | 'document.unpublished' | 'document.deleted'

/** What a mutating operation tells `after` hooks (spec section 09). */
export interface DocumentEvent {
  type: DocumentEventType
  id: string
  documentType: string
  /** The revision the write left, when a copy remains. */
  rev?: string
  operation: string
  actor: string
  time: string
}

/** Both copies of one document at one moment. `draft` is always `null` on a store without drafts. */
export interface DocumentCopies {
  draft: StoredDocument | null
  published: StoredDocument | null
}

/**
 * A document event once the store has committed the write (spec section 09),
 * with both copies of the document as they were before the call and as the
 * call left them. This is what a webhook sends.
 */
export interface CommittedEvent extends DocumentEvent {
  before: DocumentCopies
  after: DocumentCopies
}

/** A way to sign in, as `system.info` lists it. The Studio draws a button from it. */
export interface LoginMethod {
  /** The plugin that provides it. */
  plugin: string
  label: string
  /** The path that starts the login, relative to where the server is mounted. */
  start: string
  /** The path that ends the session when sent a POST, when the plugin has one. Relative, like `start`. */
  logout?: string
}

/**
 * Where a host runs. `local` trusts whoever can reach the server. `hosted`
 * requires auth plugins. `in-process` serves no requests: code in the same
 * process calls core with the actor it chooses.
 */
export type HostMode = 'local' | 'hosted' | 'in-process'

/** What a client may know about the server before signing in (spec section 08). */
export interface SystemInfo {
  mode: HostMode
  /** Whether published content can be read without signing in. */
  publicRead: boolean
  logins: LoginMethod[]
  /** Server plugins, in the order they run. */
  plugins: Array<{ name: string; prefix?: string }>
}

/** What an operation's `run` works with. */
export interface OperationContext {
  /** The name of the operation being run. */
  readonly operation: string
  readonly actor: Actor
  readonly schema: AnySchema
  readonly store: DocumentStore
  readonly assets: AssetStore | undefined
  /** Where an asset's file is fetched from. Set whenever `assets` is. */
  readonly assetUrl: AssetUrlResolver | undefined
  /** Upload limits from the config. */
  readonly uploads: UploadOptions
  readonly capabilities: StoreCapabilities
  readonly engine: QueryEngine
  /** What `system.info` reports. Set by the plugin host. */
  readonly info: SystemInfo
  /** The preview settings from the config, when it has any. */
  readonly preview: Preview | undefined
  /**
   * Set for a preview actor: the only documents its draft reads show as
   * drafts. Every other document is read as published. Pass it to the engine
   * as `draftIds`.
   */
  readonly draftIds: ReadonlySet<string> | undefined
  /** What to pass the query engine besides the query: the read rule, and a preview actor's limits. */
  readonly reading: ExecuteOptions
  /** Names and avatars for actor ids, from the auth plugins. Ids nobody knows are left out. */
  resolveActors(ids: readonly string[]): Promise<ActorProfile[]>
  /** Every registered operation. */
  readonly operations: OperationRegistry
  /** The access policy, bound to the actor. */
  readonly access: ActorAccess
  /** Validation lookups answered by the store. */
  readonly lookups: ValidationLookups
  /** The current time in the stored datetime form. */
  now(): string
  generateId(): string
  /** Write to the store and keep the query engine current. */
  write(mutations: Mutation[], options?: WriteOptions): ReturnType<DocumentStore['write']>
  /**
   * Tell whoever hears changes (`core.changes`, and through it the change
   * feed) that something kept about these documents changed, though the
   * documents themselves did not, such as their comments. They are told once
   * the operation has finished, as for a write, with `{ about: true }`. The
   * change feed passes such ids on only to callers who read drafts.
   */
  changed(ids: readonly string[]): void
  /** Record an event for `after` hooks. Nothing is emitted when the operation fails. */
  emit(type: DocumentEventType, doc: Pick<StoredDocument, '_id' | '_type'>, rev?: string): void
  /** Run another registered operation as the same actor, through the whole pipeline. */
  call(name: string, input: unknown): Promise<unknown>
}

export interface OperationDef<
  I extends AnyInput = AnyInput,
  O extends AnyInput = AnyInput,
  N extends string = string,
> {
  name: N
  /** Shown to people in the reference and to agents as the tool description. */
  description: string
  input: I
  output: O
  /** The permission an actor needs to run it. */
  permission: string
  /** False for reads. Becomes the MCP read-only annotation. */
  mutates: boolean
  /** Removes or hides content. MCP clients may ask a person to confirm. */
  destructive?: boolean
  /** Repeating the call with the same input is harmless. */
  idempotent?: boolean
  /** Store capabilities it needs. When the store lacks one, the operation is not registered. */
  requires?: ReadonlyArray<keyof StoreCapabilities>
  /**
   * Whether the call can return draft content, in its result or in an error.
   * On a store with drafts the actor then also needs `documents.readDrafts`,
   * checked before `run`. A function decides per input.
   */
  readsDrafts?: boolean | ((input: Infer<I>) => boolean)
  /** Takes a binary body besides its JSON input, as `assets.upload` does. */
  binary?: boolean
  run(ctx: OperationContext, input: Infer<I>): Promise<Infer<O>>
}

/** Any operation, with its input and output types erased. */
export type AnyOperation = Omit<OperationDef, 'readsDrafts' | 'run'> & {
  readsDrafts?: boolean | ((input: any) => boolean)
  run(ctx: OperationContext, input: any): Promise<any>
}

export type InputOf<Op> = Op extends OperationDef<infer I, any, any> ? Infer<I> : never
export type OutputOf<Op> = Op extends OperationDef<any, infer O, any> ? Infer<O> : never

/** Define an operation. Checks the name and returns the definition frozen. */
export function defineOperation<const N extends string, I extends AnyInput, O extends AnyInput>(
  def: OperationDef<I, O, N>,
): OperationDef<I, O, N> {
  if (typeof def.name !== 'string' || !OPERATION_NAME_PATTERN.test(def.name))
    throw new VandraError(
      'invalid_schema',
      `"${def.name}" is not a valid operation name. Use dot-separated segments of letters and digits, such as "documents.discardDraft".`,
    )
  if (!def.description)
    throw new VandraError('invalid_schema', `Operation "${def.name}" needs a description.`)
  if (!def.permission) throw new VandraError('invalid_schema', `Operation "${def.name}" needs a permission.`)
  return Object.freeze({ ...def })
}
