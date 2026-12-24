import {
  type DocumentStore,
  type HistoryEntry,
  type Mutation,
  type MutationResult,
  type Perspective,
  type ReadOptions,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
  type Unsubscribe,
  VandraError,
  type WriteOptions,
  type WriteResult,
} from '@vandracms/core'

export interface MemoryStoreOptions {
  /** Documents to start with, as published copies. */
  documents?: StoredDocument[]
  /** Documents to start with, as draft copies. */
  drafts?: StoredDocument[]
  /**
   * Turn capabilities off, to exercise the fallbacks core provides for
   * stores that lack them.
   */
  capabilities?: Partial<Pick<StoreCapabilities, 'transactions' | 'drafts' | 'history' | 'watch' | 'version'>>
}

export interface MemoryStore extends DocumentStore {
  /** Every copy currently held. For tests. */
  snapshot(): { published: StoredDocument[]; draft: StoredDocument[] }
}

type Copies = Record<Perspective, Map<string, StoredDocument>>

function newRev(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function sorted(copies: Map<string, StoredDocument>): StoredDocument[] {
  return [...copies.values()].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))
}

/**
 * A document store held in process memory. It is the reference implementation
 * of the store interface: small enough to read in one sitting, and exact about
 * the semantics the interface asks for.
 *
 * It does not push queries down. Core answers queries over it with its own
 * engine, which is the path every store without `query` takes.
 */
export function memoryStore(options: MemoryStoreOptions = {}): MemoryStore {
  const capabilities: StoreCapabilities = Object.freeze({
    query: false,
    search: false,
    concurrentWriters: false,
    transactions: options.capabilities?.transactions ?? true,
    drafts: options.capabilities?.drafts ?? true,
    history: options.capabilities?.history ?? true,
    watch: options.capabilities?.watch ?? true,
    version: options.capabilities?.version ?? true,
  })

  let copies: Copies = { published: new Map(), draft: new Map() }
  const history = new Map<string, HistoryEntry[]>()
  const listeners = new Set<(ids: string[]) => void>()
  let version = 0

  const requirePerspective = (perspective: Perspective | undefined): Perspective => {
    const wanted = perspective ?? 'published'
    if (wanted === 'draft' && !capabilities.drafts)
      throw new VandraError('unsupported', 'This store does not keep drafts.')
    return wanted
  }

  for (const doc of options.documents ?? []) copies.published.set(doc._id, structuredClone(doc))
  for (const doc of options.drafts ?? [])
    copies[requirePerspective('draft')].set(doc._id, structuredClone(doc))

  /** Apply one mutation to `target`. Returns the result and, on success, a history entry. */
  function apply(
    target: Copies,
    mutation: Mutation,
    opts: WriteOptions,
  ): { result: MutationResult; entry?: HistoryEntry } {
    const perspective = requirePerspective(mutation.perspective)
    const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
    const held = target[perspective]
    const current = held.get(id)
    const fail = (
      code: 'already_exists' | 'not_found' | 'conflict',
      message: string,
    ): { result: MutationResult } => ({
      result: {
        ok: false,
        id,
        perspective,
        code,
        message,
        ...(current && code === 'conflict' ? { currentRev: current._rev } : {}),
      },
    })

    if (mutation.op === 'create') {
      if (current) return fail('already_exists', `A ${perspective} copy of "${id}" already exists.`)
    } else {
      if (!current) return fail('not_found', `There is no ${perspective} copy of "${id}".`)
      if (mutation.ifRev !== undefined && mutation.ifRev !== current._rev)
        return fail(
          'conflict',
          `"${id}" has changed: expected revision ${mutation.ifRev}, found ${current._rev}.`,
        )
    }

    const base = {
      id,
      actor: opts.actor ?? (mutation.op === 'delete' ? 'system' : mutation.doc._updatedBy),
      time: new Date().toISOString(),
      operation: opts.operation ?? `store.${mutation.op}`,
      ...(opts.patches?.[id] ? { patch: opts.patches[id] } : {}),
    }

    if (mutation.op === 'delete') {
      held.delete(id)
      return { result: { ok: true, id, perspective }, entry: { ...base, rev: current!._rev } }
    }
    const doc = { ...structuredClone(mutation.doc), _rev: newRev() }
    held.set(id, doc)
    return {
      result: { ok: true, id, perspective, rev: doc._rev },
      entry: { ...base, rev: doc._rev, doc: structuredClone(doc) },
    }
  }

  return {
    name: 'memory',
    apiVersion: STORE_API_VERSION,
    capabilities,

    async get(ids: string[], opts?: ReadOptions) {
      const held = copies[requirePerspective(opts?.perspective)]
      return ids.map((id) => {
        const doc = held.get(id)
        return doc ? structuredClone(doc) : null
      })
    },

    async *list(type: string | null, opts?: ReadOptions) {
      // Take the list up front so that writes during iteration do not disturb it.
      for (const doc of sorted(copies[requirePerspective(opts?.perspective)]))
        if (type === null || doc._type === type) yield structuredClone(doc)
    },

    async write(mutations: Mutation[], opts: WriteOptions = {}): Promise<WriteResult> {
      // Refuse a draft mutation before applying anything, so that a store
      // without transactions never applies part of a write it then throws on.
      for (const mutation of mutations) requirePerspective(mutation.perspective)
      // With transactions, work on a copy and swap it in only if everything applied.
      const target: Copies = capabilities.transactions
        ? { published: new Map(copies.published), draft: new Map(copies.draft) }
        : copies
      const results: MutationResult[] = []
      const entries: HistoryEntry[] = []
      let ok = true
      for (const mutation of mutations) {
        const { result, entry } = apply(target, mutation, opts)
        results.push(result)
        if (!result.ok) {
          ok = false
          break
        }
        if (entry) entries.push(entry)
      }

      const applied = ok || !capabilities.transactions
      if (applied) {
        copies = target
        if (capabilities.history && opts.history !== false)
          for (const entry of entries) history.set(entry.id, [entry, ...(history.get(entry.id) ?? [])])
        if (entries.length > 0) {
          version++
          const ids = [...new Set(entries.map((entry) => entry.id))]
          for (const listener of [...listeners]) listener(ids)
        }
      }
      return { ok, results }
    },

    ...(capabilities.history
      ? {
          async *history(id: string) {
            for (const entry of [...(history.get(id) ?? [])]) yield structuredClone(entry)
          },
        }
      : {}),

    ...(capabilities.watch
      ? {
          watch(onChange: (ids: string[]) => void): Unsubscribe {
            listeners.add(onChange)
            return () => {
              listeners.delete(onChange)
            }
          },
        }
      : {}),

    ...(capabilities.version
      ? {
          async version() {
            return String(version)
          },
        }
      : {}),

    async close() {
      listeners.clear()
    },

    snapshot() {
      return {
        published: sorted(copies.published).map((doc) => structuredClone(doc)),
        draft: sorted(copies.draft).map((doc) => structuredClone(doc)),
      }
    },
  }
}
