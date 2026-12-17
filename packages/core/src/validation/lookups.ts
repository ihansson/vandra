import { ASSET_TYPE, type StoredDocument, stableStringify } from '../document.js'
import type { DocumentStore } from '../store.js'
import type { LookupTarget, UniqueCheck, ValidationLookups } from './types.js'

/**
 * Validation lookups answered by a document store. References are found in
 * either copy, and `published` says whether the published copy exists.
 * Uniqueness is checked against published copies.
 *
 * `isTaken` reads every published document of the type. That is correct on
 * every store and fine for small projects. A store with `query` can be given a
 * faster `isTaken` once the query engine can push the check down.
 */
export function storeLookups(store: DocumentStore): ValidationLookups {
  return {
    async documents(ids) {
      const list = [...ids]
      const found = new Map<string, LookupTarget>()
      const published = await store.get(list, { perspective: 'published' })
      const drafts = store.capabilities.drafts ? await store.get(list, { perspective: 'draft' }) : []
      list.forEach((id, i) => {
        const doc = published[i] ?? drafts[i] ?? null
        if (doc) found.set(id, target(doc, published[i] != null))
      })
      return found
    },
    async isTaken(check: UniqueCheck) {
      const wanted = stableStringify(check.value)
      const scope = Object.entries(check.scope).map(
        ([name, value]) => [name, stableStringify(value)] as const,
      )
      for await (const doc of store.list(check.type, { perspective: 'published' })) {
        if (doc._id === check.excludeId) continue
        if (stableStringify(doc[check.field]) !== wanted) continue
        if (scope.every(([name, value]) => stableStringify(doc[name]) === value)) return true
      }
      return false
    },
  }
}

function target(doc: StoredDocument, published: boolean): LookupTarget {
  const out: LookupTarget = { _type: doc._type, published }
  if (doc._type === ASSET_TYPE && typeof doc.mimeType === 'string') out.mimeType = doc.mimeType
  return out
}

/**
 * Lookups for checking many documents in one pass, as `vandra check` and
 * migrations do. The uniqueness check reads an index of the published
 * documents of the type, built once per field from `published` when given
 * and otherwise from the store on first use, instead of listing every
 * document of the type again for each document checked. The index is not
 * updated by writes, so make a new one after writing.
 */
export function indexedLookups(
  store: DocumentStore,
  published?: readonly StoredDocument[],
): ValidationLookups {
  const base = storeLookups(store)
  const byType = new Map<string, Promise<readonly StoredDocument[]>>()
  const indexes = new Map<string, Promise<Map<string, string[]>>>()
  const keyOf = (value: unknown, scope: readonly unknown[]) =>
    [value, ...scope].map((part) => stableStringify(part)).join('\u0000')
  const docsOf = (type: string): Promise<readonly StoredDocument[]> => {
    let docs = byType.get(type)
    if (!docs) {
      docs = published
        ? Promise.resolve(published.filter((doc) => doc._type === type))
        : (async () => {
            const found: StoredDocument[] = []
            for await (const doc of store.list(type, { perspective: 'published' })) found.push(doc)
            return found
          })()
      byType.set(type, docs)
    }
    return docs
  }
  return {
    documents: base.documents,
    async isTaken(check: UniqueCheck) {
      const names = Object.keys(check.scope).sort()
      const name = [check.type, check.field, ...names].join('\u0000')
      let index = indexes.get(name)
      if (!index) {
        index = docsOf(check.type).then((docs) => {
          const built = new Map<string, string[]>()
          for (const doc of docs) {
            const key = keyOf(
              doc[check.field],
              names.map((scoped) => doc[scoped]),
            )
            const ids = built.get(key)
            if (ids) ids.push(doc._id)
            else built.set(key, [doc._id])
          }
          return built
        })
        indexes.set(name, index)
      }
      const ids = (await index).get(
        keyOf(
          check.value,
          names.map((scoped) => check.scope[scoped]),
        ),
      )
      return ids?.some((id) => id !== check.excludeId) ?? false
    },
  }
}
