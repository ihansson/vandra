/**
 * A small writable store for the operation tests. Core depends on no other
 * workspace package, so it cannot use `@vandracms/store-memory` here. This one
 * follows the same rules: exact perspectives, revisions assigned on write,
 * and all-or-nothing writes when `transactions` is on.
 */
import {
  type DocumentStore,
  type HistoryEntry,
  type Mutation,
  type MutationResult,
  type Perspective,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
} from '../../src/index.js'

export interface TestStore extends DocumentStore {
  copies(id: string): { draft: StoredDocument | undefined; published: StoredDocument | undefined }
  writes: number
}

export function testStore(
  options: {
    documents?: StoredDocument[]
    drafts?: StoredDocument[]
    capabilities?: Partial<StoreCapabilities>
  } = {},
): TestStore {
  const capabilities: StoreCapabilities = {
    query: false,
    search: false,
    concurrentWriters: false,
    watch: false,
    version: false,
    transactions: true,
    drafts: true,
    history: true,
    ...options.capabilities,
  }
  let held: Record<Perspective, Map<string, StoredDocument>> = { published: new Map(), draft: new Map() }
  for (const doc of options.documents ?? []) held.published.set(doc._id, structuredClone(doc))
  for (const doc of options.drafts ?? []) held.draft.set(doc._id, structuredClone(doc))
  const history = new Map<string, HistoryEntry[]>()
  let counter = 0

  const store: TestStore = {
    name: 'test',
    apiVersion: STORE_API_VERSION,
    capabilities,
    writes: 0,
    async get(ids, opts) {
      const from = held[opts?.perspective ?? 'published']
      return ids.map((id) => (from.has(id) ? structuredClone(from.get(id)!) : null))
    },
    async *list(type, opts) {
      const all = [...held[opts?.perspective ?? 'published'].values()].sort((a, b) =>
        a._id < b._id ? -1 : 1,
      )
      for (const doc of all) if (type === null || doc._type === type) yield structuredClone(doc)
    },
    async write(mutations: Mutation[], opts = {}) {
      store.writes++
      const target = capabilities.transactions
        ? { published: new Map(held.published), draft: new Map(held.draft) }
        : held
      const results: MutationResult[] = []
      const entries: HistoryEntry[] = []
      let ok = true
      for (const mutation of mutations) {
        const perspective = mutation.perspective
        if (perspective === 'draft' && !capabilities.drafts) throw new Error('This store keeps no drafts.')
        const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
        const current = target[perspective].get(id)
        let code: 'already_exists' | 'not_found' | 'conflict' | undefined
        if (mutation.op === 'create') code = current ? 'already_exists' : undefined
        else if (!current) code = 'not_found'
        else if (mutation.ifRev !== undefined && mutation.ifRev !== current._rev) code = 'conflict'
        if (code) {
          results.push({
            ok: false,
            id,
            perspective,
            code,
            message: `${mutation.op} of the ${perspective} copy of "${id}" failed: ${code}.`,
            ...(current ? { currentRev: current._rev } : {}),
          })
          ok = false
          break
        }
        const base = {
          id,
          actor: opts.actor ?? 'system',
          time: new Date().toISOString(),
          operation: opts.operation ?? `store.${mutation.op}`,
          ...(opts.patches?.[id] ? { patch: opts.patches[id] } : {}),
        }
        if (mutation.op === 'delete') {
          target[perspective].delete(id)
          results.push({ ok: true, id, perspective })
          entries.push({ ...base, rev: current!._rev })
        } else {
          const doc = { ...structuredClone(mutation.doc), _rev: `r${++counter}` }
          target[perspective].set(id, doc)
          results.push({ ok: true, id, perspective, rev: doc._rev })
          entries.push({ ...base, rev: doc._rev, doc: structuredClone(doc) })
        }
      }
      if (ok || !capabilities.transactions) {
        held = target
        for (const entry of entries) history.set(entry.id, [entry, ...(history.get(entry.id) ?? [])])
      }
      return { ok, results }
    },
    copies: (id) => ({ draft: held.draft.get(id), published: held.published.get(id) }),
  }
  // A token that changes on any write, for the tests that want the engine's index kept current.
  if (capabilities.version) store.version = async () => `v${store.writes}`
  if (capabilities.history)
    store.history = async function* (id: string) {
      for (const entry of history.get(id) ?? []) yield structuredClone(entry)
    }
  return store
}
