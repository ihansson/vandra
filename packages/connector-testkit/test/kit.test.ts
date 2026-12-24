import type { AssetStore, DocumentStore, Mutation, StoredDocument } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { capabilityTable, checkAssetStore, checkStore, STORE_CHECKS } from '../src/checks.js'
import { referenceAssetStore } from './reference-asset-store.js'

/** The checks a store failed, by id. */
async function failures(factory: () => DocumentStore): Promise<string[]> {
  const report = await checkStore(factory, { timeoutMs: 200 })
  return report.outcomes.filter((o) => o.status === 'fail').map((o) => o.id)
}

/** Wraps the memory store, overriding parts of it. */
function broken(overrides: (inner: DocumentStore) => Partial<DocumentStore>): () => DocumentStore {
  return () => {
    const inner = memoryStore()
    const base: DocumentStore = {
      name: inner.name,
      apiVersion: inner.apiVersion,
      capabilities: inner.capabilities,
      get: inner.get,
      list: inner.list,
      write: inner.write,
      history: inner.history,
      watch: inner.watch,
      version: inner.version,
    }
    return { ...base, ...overrides(inner) }
  }
}

describe('the kit', () => {
  it('passes the reference store with every check accounted for', async () => {
    const report = await checkStore(() => memoryStore())
    expect(report.store).toBe('memory')
    expect(report.outcomes.filter((o) => o.status === 'fail')).toEqual([])
    expect(report.outcomes).toHaveLength(STORE_CHECKS.length)
    expect(new Set(STORE_CHECKS.map((c) => c.id)).size).toBe(STORE_CHECKS.length)
    const skipped = report.outcomes.filter((o) => o.status === 'skip').map((o) => o.id)
    expect(skipped).toEqual(expect.arrayContaining(['not-atomic', 'no-drafts', 'search', 'query-basic']))
  })

  it('catches a store that ignores ifRev', async () => {
    const failed = await failures(
      broken((inner) => ({
        write: (mutations: Mutation[], opts) =>
          inner.write(
            mutations.map((m) => (m.op === 'create' ? m : { ...m, ifRev: undefined }) as Mutation),
            opts,
          ),
      })),
    )
    expect(failed).toContain('if-rev')
  })

  it('catches a capability declared without its method, and a method without its capability', async () => {
    expect(await failures(broken(() => ({ version: undefined })))).toContain('capabilities-honest')
    expect(
      await failures(
        broken((inner) => ({
          capabilities: { ...inner.capabilities, history: false },
        })),
      ),
    ).toContain('capabilities-honest')
  })

  it('catches a store that claims transactions but applies a failed write in part', async () => {
    const failed = await failures(
      broken((inner) => {
        const partial = memoryStore({ capabilities: { transactions: false } })
        return {
          capabilities: inner.capabilities,
          get: partial.get,
          list: partial.list,
          write: partial.write,
        }
      }),
    )
    expect(failed).toContain('atomic')
  })

  it('catches a store that hands out shared objects', async () => {
    const failed = await failures(() => {
      const held = new Map<string, StoredDocument>()
      const inner = memoryStore()
      return {
        ...broken(() => ({}))(),
        async get(ids) {
          const docs = await inner.get(ids)
          return docs.map((doc) => {
            if (!doc) return null
            const shared = held.get(doc._rev) ?? doc
            held.set(doc._rev, shared)
            return shared
          })
        },
        list: inner.list,
        write: inner.write,
        history: inner.history,
        watch: inner.watch,
        version: inner.version,
      }
    })
    expect(failed).toContain('copies')
  })

  it('catches a store that loses fields or keeps drafts with the published copies', async () => {
    const lossy = await failures(
      broken((inner) => ({
        async get(ids, opts) {
          return (await inner.get(ids, opts)).map((doc) => (doc ? { ...doc, nothing: undefined } : null))
        },
      })),
    )
    expect(lossy).toContain('round-trip')

    const merged = await failures(
      broken((inner) => ({
        write: (mutations: Mutation[], opts) =>
          inner.write(
            mutations.map((m) => ({ ...m, perspective: 'published' }) as Mutation),
            opts,
          ),
      })),
    )
    expect(merged).toContain('drafts-separate')
  })

  it('catches watch that never fires and a version that never changes', async () => {
    const failed = await failures(
      broken(() => ({
        watch: () => () => {},
        version: async () => '1',
      })),
    )
    expect(failed).toEqual(expect.arrayContaining(['watch', 'version']))
  })

  it('catches a store that does not start empty', async () => {
    const failed = await failures(() =>
      memoryStore({
        documents: [
          {
            _id: 'left-over',
            _type: 'post',
            _rev: '1',
            _createdAt: '2026-12-01T09:30:00.000Z',
            _updatedAt: '2026-12-01T09:30:00.000Z',
            _updatedBy: 'x',
          },
        ],
      }),
    )
    expect(failed).toContain('starts-empty')
  })

  it('prints a capability table', () => {
    const table = capabilityTable({ ...memoryStore().capabilities, concurrentWriters: true })
    expect(table).toContain('| `drafts` | Separate draft and published copies | Yes |')
    expect(table).toContain('| `query` | Filters, sorts and pages inside the store | No |')
    expect(table).toContain('(declared, not tested by the kit)')
  })

  it('checks asset stores and catches one that corrupts bytes', async () => {
    expect((await checkAssetStore(() => referenceAssetStore())).passed).toBe(true)
    const corrupt = (): AssetStore => {
      const inner = referenceAssetStore()
      return {
        ...inner,
        async put(key, body, meta) {
          const bytes =
            body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer())
          await inner.put(key, new TextEncoder().encode(new TextDecoder().decode(bytes)), meta)
        },
      }
    }
    const report = await checkAssetStore(corrupt)
    expect(report.outcomes.filter((o) => o.status === 'fail').map((o) => o.id)).toContain('asset-bytes')
  })
})
