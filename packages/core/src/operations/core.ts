/**
 * The core instance (spec section 02, "One request, end to end"). It holds
 * the operation registry, the query engine and the access policy, and runs
 * every call through the same steps: resolve the operation, check the input,
 * ask the access policy, run `before` hooks, run the operation, run `after`
 * hooks. Surfaces (in-process, HTTP, MCP) only call `call`.
 *
 * Nothing here is module-level state. Several instances can share a process.
 */
import { assetUrlResolver } from '../asset-urls.js'
import {
  type Actor,
  type ActorProfile,
  generateId as defaultGenerateId,
  type StoredDocument,
  toDatetime,
} from '../document.js'
import { type CheckOptions, createQueryEngine, type QueryEngine } from '../engine/index.js'
import { VandraError } from '../errors.js'
import type { QueryExecutor } from '../query/builder.js'
import type { WhereForm } from '../query/form.js'
import type { AnyField } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import type { AssetStore, DocumentStore, StoreCapabilities } from '../store.js'
import { storeLookups, type ValidationLookups, validateDocument } from '../validation/index.js'
import {
  type AccessPolicy,
  type ActorAccess,
  ANONYMOUS_ACTOR,
  bindAccess,
  type CombinedAccess,
  combineAccess,
  denied,
  READ_DOCUMENTS,
  READ_DRAFTS,
} from './access.js'
import type { UploadOptions } from './assets.js'
import { type BuiltinInput, type BuiltinName, type BuiltinOutput, builtinOperations } from './builtin.js'
import type {
  AnyOperation,
  CommittedEvent,
  DocumentCopies,
  DocumentEvent,
  DocumentEventType,
  OperationContext,
  SystemInfo,
} from './define.js'
import { listPermissions, type PermissionInfo } from './permissions.js'
import {
  PREVIEW_OPERATIONS,
  type Preview,
  type PreviewOptions,
  previewActor,
  previewDrafts,
  previewIdsOf,
  previewOf,
  resolvePreview,
} from './preview.js'
import { createRegistry, describeOperation, type OperationInfo, type OperationRegistry } from './registry.js'

/** Names core keeps for its own operations. */
const CORE_PREFIXES = ['documents', 'assets', 'actors', 'schema', 'system', 'vandra']

export interface HookCall {
  operation: string
  actor: Actor
  input: unknown
  /**
   * The core instance the call runs on, so a hook can read or write without
   * being handed the store. Calls it makes take an explicit actor, such as
   * `pluginActor(name)`, and run their own hooks.
   */
  core: Core
  /**
   * Keep work going after the response, such as sending a webhook in the
   * background. The server passes the platform's own `waitUntil` (Vercel,
   * Cloudflare, Netlify), so the function is kept alive until the promise
   * settles. Without one the promise simply runs on, which is right for a
   * server that keeps running. A rejection goes to `onHookError`.
   */
  waitUntil(promise: Promise<unknown>): void
}

/** Keeps a serverless function alive until the promise settles. */
export type WaitUntil = (promise: Promise<unknown>) => void

/** `before` and `after` functions on operations (spec section 08). */
export interface OperationHooks {
  name?: string
  /** The operations these apply to. Leave out for every operation. */
  operations?: readonly string[]
  /**
   * Runs before the operation. Return a value to replace the input, which is
   * then checked again. Throw to reject the call.
   */
  before?(call: HookCall): unknown | Promise<unknown>
  /** Runs after the operation. It observes the result and cannot change what was written. */
  after?(call: HookCall & { output: unknown; events: readonly DocumentEvent[] }): void | Promise<void>
  /**
   * Runs once for each document the call changed, after the store committed
   * the write, with the document's copies before and after. It also runs
   * when the operation fails after a write was committed, so no committed
   * change goes unreported. The call resolves only once every `committed`
   * hook has returned, so a hook that records the event durably (in an
   * outbox, a queue) has done so before the caller hears back. Errors go to
   * `onHookError`; the write stands.
   *
   * `position` says which of the call's changes this is, counted from 0, and
   * how many there are, for a hook that gathers them into one piece of work.
   * `call` is the same object for every change of one call.
   */
  committed?(
    event: CommittedEvent,
    call: HookCall,
    position: { index: number; total: number },
  ): void | Promise<void>
}

/** What one call did to one document, for `committed` hooks. */
interface Change {
  type: string
  before: DocumentCopies
  after: DocumentCopies
  /** Set once a write to it was applied. */
  touched: boolean
}

export interface CoreConfig {
  schema: AnySchema
  store: DocumentStore
  assets?: AssetStore
  /**
   * The server's asset route, such as `/v1/assets/`, which an asset's id is
   * appended to. Unpublished files on a store with `staging`, and every file
   * under `publicRead: false` on a store that cannot sign URLs, are given
   * this URL. The server sets it. Without it the asset store's own URL is used.
   */
  assetRoute?: string
  /** Limits on uploaded files. */
  uploads?: UploadOptions
  /** Access policies, combined by intersection. With none, the default policy applies. */
  access?: AccessPolicy | readonly AccessPolicy[]
  hooks?: readonly OperationHooks[]
  /** Operations added by plugins. Their names must not use a prefix core keeps. */
  operations?: readonly AnyOperation[]
  /** What `system.info` reports. The plugin host fills this in. */
  info?: Partial<SystemInfo>
  /** Where documents are shown on the site, and the secret preview tokens are signed with. */
  preview?: PreviewOptions
  /** Names and avatars for actor ids. The plugin host answers from its auth plugins. */
  resolveActors?: (ids: readonly string[]) => Promise<ActorProfile[]>
  query?: CheckOptions
  /** The clock, for tests. */
  now?: () => Date | string | number
  generateId?: () => string
  /** Called when an `after` hook throws. The write has already happened. Defaults to `console.error`. */
  onHookError?: (error: unknown, call: HookCall) => void
}

export interface CallOptions {
  /** Who is calling. Without one the call is anonymous. */
  actor?: Actor
  /** The platform's `waitUntil`, handed to hooks. Surfaces pass the request's own. */
  waitUntil?: WaitUntil
}

export interface Core {
  readonly schema: AnySchema
  readonly store: DocumentStore
  readonly capabilities: StoreCapabilities
  readonly operations: OperationRegistry
  /**
   * The query engine. Calling it directly applies no permissions. Surfaces go
   * through `documents.query`.
   */
  readonly engine: QueryEngine
  /** Run an operation. This is the in-process surface. */
  call<N extends BuiltinName>(
    name: N,
    input: BuiltinInput<N>,
    options?: CallOptions,
  ): Promise<BuiltinOutput<N>>
  /** A plugin's operation, or a name only known at run time. A built-in name always takes the typed form. */
  call<N extends string>(
    name: N extends BuiltinName ? never : N,
    input: unknown,
    options?: CallOptions,
  ): Promise<unknown>
  /**
   * The actor a preview token stands for. It can read, and sees as drafts
   * only the document the token was issued for and the unpublished assets
   * that document uses. Rejects with `unauthenticated` for a token that is
   * wrong or has run out.
   */
  previewActor(token: string): Promise<Actor>
  /** Every permission the registered operations use, with the operations that need it. */
  permissions(): PermissionInfo[]
  /** The operations this actor holds the permission for, as tool lists show them. */
  operationsFor(actor: Actor): OperationInfo[]
  /** An executor for the typed query builder that runs `documents.query` as this actor. */
  executor(options?: CallOptions): QueryExecutor
  /**
   * Hear about changed documents, by id: every write made through this core,
   * once its operation has finished, and, on a store that can `watch`,
   * writes made elsewhere too. No permissions are applied; a surface that
   * passes the ids on filters them for its caller. `change.about` is set
   * when the documents did not change but something kept about them did,
   * such as their comments (`OperationContext.changed`). Returns a function
   * that stops listening.
   */
  changes(listener: (ids: string[], change?: ChangeDetail) => void): () => void
  close(): Promise<void>
}

/** What `core.changes` says beside the ids. */
export interface ChangeDetail {
  /** The documents did not change: something kept about them did, such as their comments. */
  about?: true
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/**
 * Store lookups whose uniqueness check runs as a query where it can, so it is
 * pushed down or answered from the engine's index instead of reading every
 * document of the type.
 */
function engineLookups(schema: AnySchema, store: DocumentStore, engine: QueryEngine): ValidationLookups {
  const base = storeLookups(store)
  return {
    documents: base.documents,
    async isTaken(check) {
      const fields = (schema.types[check.type]?.fields ?? {}) as Record<string, AnyField>
      const plain = (name: string, value: unknown) =>
        isScalar(value) &&
        (name === '_locale' ||
          (Object.hasOwn(fields, name) &&
            !fields[name]!.def.localized &&
            ['string', 'number', 'boolean', 'enum', 'date', 'datetime'].includes(fields[name]!.def.kind)))
      const parts = [[check.field, check.value] as const, ...Object.entries(check.scope)]
      if (!parts.every(([name, value]) => plain(name, value))) return base.isTaken!(check)
      const where: Record<string, unknown> = { _id: { ne: check.excludeId } }
      for (const [name, value] of parts) where[name] = { eq: value }
      const found = await engine.execute({
        from: check.type,
        where: where as never,
        select: { _id: true },
        limit: 1,
        perspective: 'published',
      })
      return found.items.length > 0
    },
  }
}

export function createCore(config: CoreConfig): Core {
  const { schema, store } = config
  const capabilities = store.capabilities
  const access: CombinedAccess = combineAccess(
    config.access === undefined
      ? []
      : Array.isArray(config.access)
        ? config.access
        : [config.access as AccessPolicy],
  )

  const assetUrl = config.assets
    ? assetUrlResolver(config.assets, {
        route: config.assetRoute,
        publicRead: config.info?.publicRead ?? true,
      })
    : undefined

  let lookups!: ValidationLookups
  const engine = createQueryEngine({
    schema,
    store,
    ...(config.assets ? { assets: config.assets } : {}),
    ...(assetUrl ? { assetUrl } : {}),
    ...config.query,
    // A draft row is incomplete while it does not pass complete validation.
    isComplete: async (doc: StoredDocument) =>
      (await validateDocument(schema, doc, { level: 'complete', lookups })).ok,
  })
  lookups = engineLookups(schema, store, engine)

  for (const operation of config.operations ?? []) {
    const prefix = operation.name.split('.')[0]!
    if (CORE_PREFIXES.includes(prefix))
      throw new VandraError(
        'invalid_schema',
        `The operation "${operation.name}" uses the prefix "${prefix}.", which belongs to core.`,
      )
  }
  const preview: Preview | undefined = config.preview ? resolvePreview(config.preview, schema) : undefined
  // An operation that cannot work is left out, so no surface lists it: the
  // asset operations without an asset store, direct uploads unless the asset
  // store takes them, and the preview link without preview settings.
  const signedUpload = Boolean(config.assets?.capabilities.signedUpload && config.assets.signedUploadUrl)
  const builtins = builtinOperations.filter((operation) => {
    if (operation.name === 'assets.requestUpload' || operation.name === 'assets.completeUpload')
      return signedUpload
    if (operation.name.startsWith('assets.')) return config.assets !== undefined
    if (operation.name === 'documents.preview') return preview !== undefined
    return true
  })
  const operations = createRegistry([...builtins, ...(config.operations ?? [])], { capabilities })
  const hooks = [...(config.hooks ?? [])]
  const hooksFor = (name: string) =>
    hooks.filter((hook) => !hook.operations || hook.operations.includes(name))
  const onHookError =
    config.onHookError ??
    ((error: unknown, call: HookCall) => console.error(`after hook for ${call.operation} failed`, error))

  const info: SystemInfo = Object.freeze({
    mode: config.info?.mode ?? 'local',
    publicRead: config.info?.publicRead ?? true,
    logins: [...(config.info?.logins ?? [])],
    plugins: [...(config.info?.plugins ?? [])],
  })

  const now = () => toDatetime(config.now ? config.now() : Date.now())

  async function deliverCommitted(
    targets: readonly OperationHooks[],
    changes: ReadonlyMap<string, Change>,
    events: readonly DocumentEvent[],
    call: HookCall,
  ): Promise<void> {
    const committed: CommittedEvent[] = []
    const told = new Set<string>()
    for (const event of events) {
      const change = changes.get(event.id)
      if (!change?.touched) continue
      told.add(event.id)
      committed.push({ ...event, before: change.before, after: change.after })
    }
    // A write the operation did not report, because it failed after the
    // write, is still a change someone may need to hear about.
    for (const [id, change] of changes) {
      if (!change.touched || told.has(id)) continue
      const had = change.before.draft ?? change.before.published
      const has = change.after.draft ?? change.after.published
      const type: DocumentEventType = !had
        ? 'document.created'
        : has
          ? 'document.updated'
          : 'document.deleted'
      committed.push({
        type,
        id,
        documentType: change.type,
        ...(has ? { rev: has._rev } : {}),
        operation: call.operation,
        actor: call.actor.id,
        time: now(),
        before: change.before,
        after: change.after,
      })
    }
    for (const [index, event] of committed.entries())
      for (const hook of targets) {
        try {
          await hook.committed!(event, call, { index, total: committed.length })
        } catch (error) {
          onHookError(error, call)
        }
      }
  }

  // Who hears about changes (`changes`), and the store's own watcher while anyone does.
  const listeners = new Set<(ids: string[], change?: ChangeDetail) => void>()
  let unwatchStore: (() => void) | undefined
  function tell(ids: string[], change?: ChangeDetail): void {
    for (const listener of [...listeners])
      try {
        if (change) listener(ids, change)
        else listener(ids)
      } catch (error) {
        console.error('A change listener failed', error)
      }
  }
  function changes(listener: (ids: string[], change?: ChangeDetail) => void): () => void {
    listeners.add(listener)
    if (listeners.size === 1 && capabilities.watch && store.watch)
      unwatchStore = store.watch((ids) => tell([...ids]))
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return
      unwatchStore?.()
      unwatchStore = undefined
    }
  }

  async function call(name: string, rawInput: unknown, options: CallOptions = {}): Promise<unknown> {
    const actor = options.actor ?? ANONYMOUS_ACTOR
    const platformWaitUntil = options.waitUntil
    const operation = operations.get(name)
    if (!operation) {
      const missing = operations.unavailable().find((entry) => entry.name === name)
      if (builtinOperations.some((operation) => operation.name === name)) {
        const [reason, lacking] =
          name === 'documents.preview'
            ? ['the config has no "preview" settings', 'preview']
            : config.assets
              ? [`the "${config.assets.name}" asset store does not take direct uploads`, 'signedUpload']
              : ['no asset store is configured', 'assets']
        throw new VandraError('unsupported', `${name} is not available: ${reason}.`, {
          details: { operation: name, missing: [lacking] },
        })
      }
      if (missing)
        throw new VandraError(
          'unsupported',
          `${name} is not available: the "${store.name}" store lacks ${missing.missing.join(', ')}.`,
          { details: { operation: name, missing: missing.missing } },
        )
      throw new VandraError('not_found', `There is no operation named "${String(name)}".`, {
        details: { operation: name },
      })
    }

    // A preview token reads. Whatever the access policies make of its actor, it does nothing else.
    const previewed = previewOf(actor)
    if (previewed !== undefined && (operation.mutates || !PREVIEW_OPERATIONS.has(name)))
      throw new VandraError('forbidden', `A preview token cannot run ${name}. It only reads.`, {
        details: { operation: name },
      })

    let input = operation.input.parse(rawInput, `The input to ${name}`)
    const bound = bindAccess(access, actor)
    bound.require(operation.permission)

    const hookCall = (): HookCall => {
      const call: HookCall = {
        operation: name,
        actor,
        input,
        core: instance,
        waitUntil(promise) {
          const watched = Promise.resolve(promise).catch((error) => onHookError(error, call))
          platformWaitUntil?.(watched)
        },
      }
      return call
    }

    for (const hook of hooksFor(name)) {
      if (!hook.before) continue
      const replaced = await hook.before(hookCall())
      if (replaced !== undefined) input = operation.input.parse(replaced, `The input to ${name}`)
    }

    const readsDrafts =
      typeof operation.readsDrafts === 'function' ? operation.readsDrafts(input) : operation.readsDrafts
    // A store without drafts has nothing unpublished to protect.
    if (readsDrafts && capabilities.drafts && !bound.permits(READ_DRAFTS))
      throw denied(actor, `${name} reads drafts, which needs the permission "${READ_DRAFTS}".`, {
        permission: READ_DRAFTS,
      })

    const previewIds = previewIdsOf(actor)
    const draftIds =
      previewIds !== undefined && capabilities.drafts
        ? await previewDrafts(schema, store, previewIds)
        : undefined

    // A preview link reads the drafts it was made for, with the new assets
    // those drafts use, and beyond those exactly what an anonymous request reads.
    // The policies are asked about the anonymous actor, not about the link, so
    // no policy has to know what a preview link is to get this right.
    const scoped: ActorAccess =
      previewed === undefined
        ? bound
        : {
            ...bound,
            read(type) {
              // A type limit the link inherited from whoever made it still holds.
              const types = actor.claims.types
              if (Array.isArray(types) && !types.includes(type)) return false
              const anyone = access.permits(ANONYMOUS_ACTOR, READ_DOCUMENTS)
                ? access.read(ANONYMOUS_ACTOR, type, { perspective: 'published' })
                : false
              if (anyone === true) return true
              const own: WhereForm = { _id: { in: [...(draftIds ?? previewIds ?? [])] } }
              return anyone === false ? own : { $or: [own, anyone] }
            },
          }

    const previewToken = previewed !== undefined ? actor.claims.token : undefined
    const assetToken = typeof previewToken === 'string' ? previewToken : undefined

    const events: DocumentEvent[] = []
    const written = new Set<string>()
    const about = new Set<string>()
    const committedHooks = hooksFor(name).filter((hook) => hook.committed)
    // Both copies of every document this call writes, before and after, kept
    // only when a `committed` hook will be told.
    const changes = new Map<string, Change>()
    const ctx: OperationContext = {
      operation: name,
      actor,
      schema,
      store,
      assets: config.assets,
      assetUrl:
        assetUrl && assetToken ? (asset, published) => assetUrl(asset, published, assetToken) : assetUrl,
      uploads: config.uploads ?? {},
      capabilities,
      engine,
      info,
      preview,
      draftIds,
      reading: {
        read: scoped.read,
        ...(draftIds ? { draftIds } : {}),
        ...(assetToken ? { previewToken: assetToken } : {}),
      },
      operations,
      resolveActors: async (ids) => (config.resolveActors ? config.resolveActors(ids) : []),
      access: scoped,
      lookups,
      now,
      generateId: config.generateId ?? (() => defaultGenerateId()),
      async write(mutations, writeOptions) {
        const ids = mutations.map((m) => (m.op === 'delete' ? m.id : m.doc._id))
        if (committedHooks.length) {
          const fresh = [...new Set(ids)].filter((id) => !changes.has(id))
          if (fresh.length) {
            const published = await store.get(fresh, { perspective: 'published' })
            const drafts = capabilities.drafts ? await store.get(fresh, { perspective: 'draft' }) : []
            fresh.forEach((id, at) => {
              const before = { draft: drafts[at] ?? null, published: published[at] ?? null }
              const type = (before.draft ?? before.published)?._type ?? ''
              changes.set(id, { type, before, after: { ...before }, touched: false })
            })
          }
        }
        const result = await store.write(mutations, { actor: actor.id, operation: name, ...writeOptions })
        engine.invalidate(ids)
        if (listeners.size)
          result.results.forEach((entry, at) => {
            if (entry.ok) written.add(ids[at]!)
          })
        // With transactions a failure means nothing was applied.
        if (committedHooks.length && (result.ok || !capabilities.transactions))
          result.results.forEach((entry, at) => {
            if (!entry.ok) return
            const mutation = mutations[at]!
            const change = changes.get(ids[at]!)!
            const copy =
              mutation.op === 'delete' ? null : { ...mutation.doc, _rev: entry.rev ?? mutation.doc._rev }
            change.after[mutation.perspective] = copy
            if (copy) change.type = copy._type
            change.touched = true
          })
        return result
      },
      changed(ids) {
        for (const id of ids) if (typeof id === 'string') about.add(id)
      },
      emit(type, doc, rev) {
        events.push({
          type,
          id: doc._id,
          documentType: doc._type,
          ...(rev !== undefined ? { rev } : {}),
          operation: name,
          actor: actor.id,
          time: now(),
        })
      },
      call: (other, otherInput) =>
        call(other, otherInput, { actor, ...(platformWaitUntil ? { waitUntil: platformWaitUntil } : {}) }),
    }

    let output: unknown
    try {
      output = await operation.run(ctx, input)
    } finally {
      if (written.size) tell([...written])
      if (about.size && listeners.size) tell([...about], { about: true })
      if (committedHooks.length) await deliverCommitted(committedHooks, changes, events, hookCall())
    }

    for (const hook of hooksFor(name)) {
      if (!hook.after) continue
      const after = hookCall()
      try {
        await hook.after({ ...after, output, events })
      } catch (error) {
        onHookError(error, after)
      }
    }
    return output
  }

  const instance: Core = {
    schema,
    store,
    capabilities,
    operations,
    engine,
    call: call as Core['call'],
    previewActor: (token) => previewActor(preview, token, Date.parse(now())),
    permissions: () => listPermissions(operations),
    operationsFor: (actor) =>
      operations
        .list()
        .filter((operation) => access.permits(actor, operation.permission))
        .map(describeOperation),
    executor:
      (options = {}) =>
      (query) =>
        call('documents.query', query, options) as ReturnType<QueryExecutor>,
    changes,
    async close() {
      listeners.clear()
      unwatchStore?.()
      engine.close()
      await store.close?.()
    },
  }
  return instance
}
