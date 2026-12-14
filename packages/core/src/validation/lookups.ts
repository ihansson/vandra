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
