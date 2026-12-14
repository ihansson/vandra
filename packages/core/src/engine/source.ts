/**
 * Where the engine reads documents from.
 *
 * `DocumentIndex` is the fallback for stores that cannot run queries
 * themselves (spec section 06): it lists the store once, keeps the documents
 * by id, type and translation group together with the reference edges between
 * them, and stays current through `watch`, the store's version token, or
 * `invalidate`.
 *
 * `StoreSource` is used when the store runs the query itself. It fetches by id
 * and asks the store for translations and referrers, and falls back to the
 * index for anything the store answers with `Unsupported`.
 */
import type { Perspective, StoredDocument } from '../document.js'
import type { FieldDef } from '../schema/fields.js'
import { type DocumentStore, type Unsubscribe, Unsupported } from '../store.js'
import { translationGroup } from './locale.js'
import { isObj, refIds } from './util.js'

export interface Source {
  /** Fetch documents so that `peek` can answer for them. */
  load(ids: Iterable<string>): Promise<void>
  /** A document fetched earlier, or undefined when it does not exist or was not loaded. */
  peek(id: string): StoredDocument | undefined
  /** True when the document read was a draft copy. Valid once loaded. */
  isDraft(id: string): boolean
  byType(type: string): Promise<StoredDocument[]>
  /** Every language version of a document of a document-localised type, itself included. */
  versions(doc: StoredDocument): Promise<StoredDocument[]>
  /** The documents of `type` whose reference field `field` points at `id`. */
  referrers(id: string, type: string, field: string, def: Readonly<FieldDef>): Promise<StoredDocument[]>
}

export async function getOne(source: Source, id: string): Promise<StoredDocument | undefined> {
  await source.load([id])
  return source.peek(id)
}

/** Every id referenced anywhere inside a value. Needs no schema. */
function collectRefs(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out)
  } else if (isObj(value)) {
    if (typeof value._ref === 'string') out.add(value._ref)
    for (const item of Object.values(value)) if (typeof item === 'object') collectRefs(item, out)
  }
}

function addTo<K>(map: Map<K, Set<string>>, key: K, id: string): void {
  const set = map.get(key)
  if (set) set.add(id)
  else map.set(key, new Set([id]))
}

function removeFrom<K>(map: Map<K, Set<string>>, key: K, id: string): void {
  const set = map.get(key)
  if (!set) return
  set.delete(id)
  if (set.size === 0) map.delete(key)
}

/** One perspective of the store, held in memory. */
class View implements Source {
  readonly byId = new Map<string, StoredDocument>()
  readonly #types = new Map<string, Set<string>>()
  readonly #groups = new Map<string, Set<string>>()
  /** Target id to the ids of the documents that reference it. */
  readonly #incoming = new Map<string, Set<string>>()
  readonly #outgoing = new Map<string, Set<string>>()
  readonly #drafts = new Set<string>()

  set(doc: StoredDocument, draft: boolean): void {
    this.remove(doc._id)
    this.byId.set(doc._id, doc)
    addTo(this.#types, doc._type, doc._id)
    addTo(this.#groups, translationGroup(doc), doc._id)
    const refs = new Set<string>()
    collectRefs(doc, refs)
    this.#outgoing.set(doc._id, refs)
    for (const target of refs) addTo(this.#incoming, target, doc._id)
    if (draft) this.#drafts.add(doc._id)
  }

  remove(id: string): void {
    const doc = this.byId.get(id)
    if (!doc) return
    this.byId.delete(id)
    removeFrom(this.#types, doc._type, id)
    removeFrom(this.#groups, translationGroup(doc), id)
    for (const target of this.#outgoing.get(id) ?? []) removeFrom(this.#incoming, target, id)
    this.#outgoing.delete(id)
    this.#drafts.delete(id)
  }

  #docs(ids: Iterable<string> | undefined): StoredDocument[] {
    const out: StoredDocument[] = []
    for (const id of ids ?? []) {
      const doc = this.byId.get(id)
      if (doc) out.push(doc)
    }
    return out
  }

  async load(): Promise<void> {}
  peek(id: string): StoredDocument | undefined {
    return this.byId.get(id)
  }
  isDraft(id: string): boolean {
    return this.#drafts.has(id)
  }
  async byType(type: string): Promise<StoredDocument[]> {
    return this.#docs(this.#types.get(type))
  }
  async versions(doc: StoredDocument): Promise<StoredDocument[]> {
    return this.#docs(this.#groups.get(translationGroup(doc))).filter((other) => other._type === doc._type)
  }
  async referrers(
    id: string,
    type: string,
    field: string,
    def: Readonly<FieldDef>,
  ): Promise<StoredDocument[]> {
    return this.#docs(this.#incoming.get(id)).filter(
      (doc) => doc._type === type && refIds(def, doc[field]).includes(id),
    )
  }
}

export class DocumentIndex {
  readonly #store: DocumentStore
  readonly #views: Partial<Record<Perspective, Promise<View>>> = {}
  readonly #pending: Record<Perspective, Set<string>> = { published: new Set(), draft: new Set() }
  readonly #unwatch: Unsubscribe | undefined
  #version: string | undefined

  constructor(store: DocumentStore) {
    this.#store = store
    this.#unwatch =
      store.capabilities.watch && store.watch ? store.watch((ids) => this.invalidate(ids)) : undefined
  }

  /** Tell the index that documents changed. With no ids, everything is read again. */
  invalidate(ids?: Iterable<string>): void {
    if (!ids) {
      delete this.#views.published
      delete this.#views.draft
      return
    }
    for (const id of ids) {
      this.#pending.published.add(id)
      this.#pending.draft.add(id)
    }
  }

  close(): void {
    this.#unwatch?.()
  }

  /** The current state of one perspective. `draft` is the overlay: the draft copy where one exists. */
  async source(perspective: Perspective): Promise<Source> {
    const store = this.#store
    if (!this.#unwatch && store.capabilities.version && store.version) {
      const version = await store.version()
      if (version !== this.#version) this.invalidate()
      this.#version = version
    }
    const building = this.#views[perspective] ?? this.#build(perspective)
    this.#views[perspective] = building
    let view: View
    try {
      view = await building
    } catch (error) {
      if (this.#views[perspective] === building) delete this.#views[perspective]
      throw error
    }
    const pending = this.#pending[perspective]
    if (pending.size > 0) {
      const ids = [...pending]
      pending.clear()
      const published = await store.get(ids, { perspective: 'published' })
      const drafts = perspective === 'draft' ? await store.get(ids, { perspective: 'draft' }) : []
      for (const [index, id] of ids.entries()) {
        const doc = drafts[index] ?? published[index]
        if (doc) view.set(doc, Boolean(drafts[index]))
        else view.remove(id)
      }
    }
    return view
  }

  async #build(perspective: Perspective): Promise<View> {
    this.#pending[perspective].clear()
    const view = new View()
    for await (const doc of this.#store.list(null, { perspective: 'published' })) view.set(doc, false)
    if (perspective === 'draft')
      for await (const doc of this.#store.list(null, { perspective: 'draft' })) view.set(doc, true)
    return view
  }
}

export class StoreSource implements Source {
  readonly #store: DocumentStore
  readonly #perspective: Perspective
  readonly #fallback: () => Promise<Source>
  readonly #docs = new Map<string, StoredDocument | null>()
  readonly #drafts = new Set<string>()

  constructor(store: DocumentStore, perspective: Perspective, fallback: () => Promise<Source>) {
    this.#store = store
    this.#perspective = perspective
    this.#fallback = fallback
  }

  async load(ids: Iterable<string>): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.#docs.has(id))
    if (missing.length === 0) return
    const drafts =
      this.#perspective === 'draft' ? await this.#store.get(missing, { perspective: 'draft' }) : []
    const rest = missing.filter((_id, index) => !drafts[index])
    const published = rest.length > 0 ? await this.#store.get(rest, { perspective: 'published' }) : []
    for (const [index, id] of missing.entries()) {
      const draft = drafts[index]
      if (draft) this.#drafts.add(id)
      this.#docs.set(id, draft ?? published[rest.indexOf(id)] ?? null)
    }
  }

  peek(id: string): StoredDocument | undefined {
    return this.#docs.get(id) ?? undefined
  }

  isDraft(id: string): boolean {
    return this.#drafts.has(id)
  }

  async byType(type: string): Promise<StoredDocument[]> {
    return (await this.#fallback()).byType(type)
  }

  async versions(doc: StoredDocument): Promise<StoredDocument[]> {
    if (doc._translationKey === undefined) return [doc]
    const result = await this.#store.query?.({
      from: doc._type,
      where: { _translationKey: doc._translationKey },
      perspective: this.#perspective,
    })
    if (!result || result === Unsupported) return (await this.#fallback()).versions(doc)
    return result.documents
  }

  async referrers(
    id: string,
    type: string,
    field: string,
    def: Readonly<FieldDef>,
  ): Promise<StoredDocument[]> {
    const result = await this.#store.query?.({
      from: type,
      where: { [field]: def.kind === 'array' ? { contains: id } : id },
      perspective: this.#perspective,
    })
    if (!result || result === Unsupported) return (await this.#fallback()).referrers(id, type, field, def)
    return result.documents
  }
}
