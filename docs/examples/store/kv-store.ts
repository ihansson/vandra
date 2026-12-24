import {
  type DocumentStore,
  type Mutation,
  type MutationResult,
  type Perspective,
  type ReadOptions,
  STORE_API_VERSION,
  type StoredDocument,
  type WriteResult,
} from '@vandracms/core'

/** Any key-value service: Redis, Workers KV, Deno KV, a Map. */
export interface KeyValue {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  /** Every key that starts with `prefix`, in any order. */
  keys(prefix: string): AsyncIterable<string>
}

export interface KvStoreOptions {
  kv: KeyValue
  /** Put before every key, so several projects can share one service. */
  prefix?: string
}

/**
 * A document store on a key-value service. Each copy of a document is one
 * key, `<prefix><perspective>/<id>`, holding the document as JSON.
 */
export function kvStore({ kv, prefix = 'vandra/' }: KvStoreOptions): DocumentStore {
  const key = (perspective: Perspective, id: string) => `${prefix}${perspective}/${id}`
  const read = async (perspective: Perspective, id: string) => {
    const text = await kv.get(key(perspective, id))
    return text === undefined ? null : (JSON.parse(text) as StoredDocument)
  }

  async function apply(mutation: Mutation): Promise<MutationResult> {
    const { perspective } = mutation
    const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
    const current = await read(perspective, id)
    const fail = (code: 'already_exists' | 'not_found' | 'conflict', message: string): MutationResult => ({
      ok: false,
      id,
      perspective,
      code,
      message,
      ...(code === 'conflict' && current ? { currentRev: current._rev } : {}),
    })

    if (mutation.op === 'create') {
      if (current) return fail('already_exists', `A ${perspective} copy of "${id}" already exists.`)
    } else {
      if (!current) return fail('not_found', `There is no ${perspective} copy of "${id}".`)
      if (mutation.ifRev !== undefined && mutation.ifRev !== current._rev)
        return fail('conflict', `"${id}" has changed since revision ${mutation.ifRev}.`)
    }

    if (mutation.op === 'delete') {
      await kv.delete(key(perspective, id))
      return { ok: true, id, perspective }
    }
    // The store assigns the revision and ignores any `_rev` it is given.
    const rev = crypto.randomUUID()
    await kv.set(key(perspective, id), JSON.stringify({ ...mutation.doc, _rev: rev }))
    return { ok: true, id, perspective, rev }
  }

  return {
    name: 'kv',
    apiVersion: STORE_API_VERSION,
    capabilities: {
      query: false,
      transactions: false,
      drafts: true,
      history: false,
      search: false,
      watch: false,
      version: false,
      concurrentWriters: false,
    },

    async get(ids: string[], opts?: ReadOptions) {
      const perspective = opts?.perspective ?? 'published'
      return Promise.all(ids.map((id) => read(perspective, id)))
    },

    async *list(type: string | null, opts?: ReadOptions) {
      const start = `${prefix}${opts?.perspective ?? 'published'}/`
      const keys: string[] = []
      for await (const found of kv.keys(start)) keys.push(found)
      for (const found of keys.sort()) {
        const text = await kv.get(found)
        if (text === undefined) continue // deleted while we were listing
        const doc = JSON.parse(text) as StoredDocument
        if (type === null || doc._type === type) yield doc
      }
    },

    async write(mutations: Mutation[]): Promise<WriteResult> {
      // No transactions: apply in order and stop at the first failure.
      const results: MutationResult[] = []
      for (const mutation of mutations) {
        const result = await apply(mutation)
        results.push(result)
        if (!result.ok) return { ok: false, results }
      }
      return { ok: true, results }
    },
  }
}

/** A `KeyValue` on a `Map`, for tests and for trying the store out. */
export function memoryKv(map = new Map<string, string>()): KeyValue {
  return {
    async get(key) {
      return map.get(key)
    },
    async set(key, value) {
      map.set(key, value)
    },
    async delete(key) {
      map.delete(key)
    },
    async *keys(prefix) {
      for (const key of [...map.keys()]) if (key.startsWith(prefix)) yield key
    },
  }
}
