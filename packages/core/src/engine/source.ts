/**
 * Where the engine reads documents from.
 *
 * `DocumentIndex` is the fallback for stores that cannot run queries
 * themselves (spec section 06): it lists the store once and keeps, for each
 * document, what queries filter, sort and join on, by id, type and translation
 * group, together with the reference edges between documents. Large values are
 * left out and read back from the store through `full` when a query returns
 * them. It stays current through `watch`, the store's version token, or
 * `invalidate`.
 *
 * `StoreSource` is used when the store runs the query itself. It fetches by id
 * and asks the store for translations and referrers, and falls back to the
 * index for anything the store answers with `Unsupported`.
 */
import type { Perspective, StoredDocument } from '../document.js'
import type { FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import { type DocumentStore, type Unsubscribe, Unsupported } from '../store.js'
import { type Lean, leanProjector, withoutCut } from './lean.js'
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
  /**
   * The same documents with every value in place, in the same order. What the
   * other methods return is enough to filter and order by, and may leave large
   * values out. Name the top-level `fields` that will be read to skip the
   * documents that already have them. Without `fields`, everything is wanted.
   */
  full(docs: StoredDocument[], fields?: readonly string[]): Promise<StoredDocument[]>
}

export interface IndexOptions {
  /**
   * Keep only what queries filter, sort and join on, and read the rest from
   * the store when a query returns it. Default true. With false the index
   * holds every document whole.
   */
  lean?: boolean
  /** How many whole documents are kept ready after being read back. Default 256. */
  cacheSize?: number
}

/** Reads whole documents back from the store. `draft` says which copy each id is. */
type Fetch = (ids: string[], draft: (id: string) => boolean) => Promise<Array<StoredDocument | null>>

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
  /** The fields left out of each document that is not held whole. */
  readonly #cut = new Map<string, readonly string[]>()
  /** Whole documents read back from the store, oldest first. */
  readonly #whole = new Map<string, StoredDocument>()
  readonly #reading = new Map<string, Promise<StoredDocument | null>>()
  readonly #project: ((doc: StoredDocument) => Lean) | undefined
  readonly #fetch: Fetch
  readonly #cacheSize: number

  constructor(project: ((doc: StoredDocument) => Lean) | undefined, fetch: Fetch, cacheSize: number) {
    this.#project = project
    this.#fetch = fetch
    this.#cacheSize = cacheSize
  }

  set(doc: StoredDocument, draft: boolean): void {
    this.remove(doc._id)
    // The edges come from the whole document, so references inside rich text and blocks count.
    const refs = new Set<string>()
    collectRefs(doc, refs)
    const lean = this.#project?.(doc)
    this.byId.set(doc._id, lean ? lean.doc : doc)
    if (lean?.cut) this.#cut.set(doc._id, lean.cut)
    addTo(this.#types, doc._type, doc._id)
    addTo(this.#groups, translationGroup(doc), doc._id)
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
    this.#cut.delete(id)
    this.#whole.delete(id)
  }

  async full(docs: StoredDocument[], fields?: readonly string[]): Promise<StoredDocument[]> {
    if (this.#cut.size === 0) return docs
    const cutOf = (doc: StoredDocument): readonly string[] | undefined => {
      // Only a document as this index holds it can be missing anything.
      if (this.byId.get(doc._id) !== doc) return undefined
      const cut = this.#cut.get(doc._id)
      return cut && (!fields || cut.some((name) => fields.includes(name))) ? cut : undefined
    }
    // Decided once, because the index may change while the store is being read.
    const cuts = docs.map(cutOf)
    const wanted = docs.filter((_doc, at) => cuts[at])
    if (wanted.length === 0) return docs
    const whole = new Map<string, StoredDocument | null>()
    const missing: string[] = []
    const waiting: Array<Promise<void>> = []
    for (const doc of wanted) {
      const id = doc._id
      const held = this.#whole.get(id)
      const reading = this.#reading.get(id)
      if (held && held._rev === doc._rev) {
        // Used again, so it moves to the young end.
        this.#whole.delete(id)
        this.#whole.set(id, held)
        whole.set(id, held)
      } else if (reading)
        waiting.push(
          reading.then((found) => {
            whole.set(id, found)
          }),
        )
      else if (!whole.has(id)) {
        whole.set(id, null)
        missing.push(id)
      }
    }
    if (missing.length > 0) {
      const fetched = this.#fetch(missing, (id) => this.#drafts.has(id))
      for (const [at, id] of missing.entries()) {
        const one = fetched.then((found) => found[at] ?? null)
        // A failure is reported once, by the call below that waits for the whole read.
        one.catch(() => undefined)
        this.#reading.set(id, one)
      }
      try {
        for (const [at, found] of (await fetched).entries()) {
          const id = missing[at]!
          whole.set(id, found)
          // Kept only while the index still holds the document it was read for.
          if (found && this.byId.has(id)) this.#whole.set(id, found)
        }
      } finally {
        for (const id of missing) this.#reading.delete(id)
      }
      for (const id of this.#whole.keys()) {
        if (this.#whole.size <= this.#cacheSize) break
        this.#whole.delete(id)
      }
    }
    await Promise.all(waiting)
    // A document removed from the store since it was indexed comes back without the values left out.
    return docs.map((doc, at) => {
      const cut = cuts[at]
      return cut ? (whole.get(doc._id) ?? withoutCut(doc, cut)) : doc
    })
  }

  #docs(ids: Iterable<string> | undefined): StoredDocument[] {
    const out: StoredDocument[] = []
    for (const id of ids ?? []) {
      const doc = this.byId.get(id)
      if (doc) out.push(doc)
    }
    return out
  }

  /** Every document with a reference to `id` anywhere inside it, whole. */
  async referencing(id: string): Promise<Array<{ doc: StoredDocument; draft: boolean }>> {
    const whole = await this.full(this.#docs(this.#incoming.get(id)))
    return whole.map((doc) => ({ doc, draft: this.#drafts.has(doc._id) }))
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

/**
 * The published copies, with the draft copy shown for a few named documents
 * only. This is what a preview token reads: the document it was issued for as
 * a draft, and everything else as the public sees it.
 */
export class OverlaySource implements Source {
  readonly #published: Source
  readonly #draft: Source
  readonly #ids: ReadonlySet<string>

  constructor(published: Source, draft: Source, ids: ReadonlySet<string>) {
    this.#published = published
    this.#draft = draft
    this.#ids = ids
  }

  #merge(published: StoredDocument[], draft: StoredDocument[]): StoredDocument[] {
    return [
      ...published.filter((doc) => !this.#ids.has(doc._id)),
      ...draft.filter((doc) => this.#ids.has(doc._id)),
    ]
  }

  async load(ids: Iterable<string>): Promise<void> {
    const list = [...ids]
    await Promise.all([
      this.#published.load(list.filter((id) => !this.#ids.has(id))),
      this.#draft.load(list.filter((id) => this.#ids.has(id))),
    ])
  }
  peek(id: string): StoredDocument | undefined {
    return this.#ids.has(id) ? this.#draft.peek(id) : this.#published.peek(id)
  }
  isDraft(id: string): boolean {
    return this.#ids.has(id) && this.#draft.isDraft(id)
  }
  async byType(type: string): Promise<StoredDocument[]> {
    return this.#merge(await this.#published.byType(type), await this.#draft.byType(type))
  }
  async versions(doc: StoredDocument): Promise<StoredDocument[]> {
    return this.#merge(await this.#published.versions(doc), await this.#draft.versions(doc))
  }
  async referrers(
    id: string,
    type: string,
    field: string,
    def: Readonly<FieldDef>,
  ): Promise<StoredDocument[]> {
    return this.#merge(
      await this.#published.referrers(id, type, field, def),
      await this.#draft.referrers(id, type, field, def),
    )
  }
  async full(docs: StoredDocument[], fields?: readonly string[]): Promise<StoredDocument[]> {
    // Each document goes back to the source that holds it.
    const fromDraft = docs.map((doc) => this.#ids.has(doc._id))
    const drafts = await this.#draft.full(
      docs.filter((_doc, at) => fromDraft[at]),
      fields,
    )
    const published = await this.#published.full(
      docs.filter((_doc, at) => !fromDraft[at]),
      fields,
    )
    return docs.map((_doc, at) => (fromDraft[at] ? drafts.shift()! : published.shift()!))
  }
}

export class DocumentIndex {
  readonly #store: DocumentStore
  readonly #views: Partial<Record<Perspective, Promise<View>>> = {}
  readonly #pending: Record<Perspective, Set<string>> = { published: new Set(), draft: new Set() }
  readonly #unwatch: Unsubscribe | undefined
  readonly #project: ((doc: StoredDocument) => Lean) | undefined
  readonly #cacheSize: number
  #version: string | undefined

  constructor(store: DocumentStore, schema: AnySchema, options: IndexOptions = {}) {
    this.#store = store
    this.#project = options.lean === false ? undefined : leanProjector(schema)
    this.#cacheSize = Math.max(0, options.cacheSize ?? 256)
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

  /**
   * True when the index hears of every write to the store, through `watch`
   * or the version token. Without either it only knows of the writes it is
   * told about, which is not enough to answer for a check that guards a delete.
   */
  get tracksStore(): boolean {
    return Boolean(this.#unwatch) || Boolean(this.#store.capabilities.version && this.#store.version)
  }

  /**
   * Every document that holds a reference to `id`, from the reference edges.
   * In the `draft` perspective each entry says whether it is a draft copy.
   */
  async referencing(
    id: string,
    perspective: Perspective,
  ): Promise<Array<{ doc: StoredDocument; draft: boolean }>> {
    return ((await this.source(perspective)) as View).referencing(id)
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
    const store = this.#store
    const view = new View(
      this.#project,
      async (ids, draft) => {
        const drafts = ids.filter(draft)
        const published = ids.filter((id) => !draft(id))
        const found = new Map<string, StoredDocument | null>()
        const read = async (wanted: string[], from: Perspective) => {
          if (wanted.length === 0) return
          const docs = await store.get(wanted, { perspective: from })
          for (const [at, id] of wanted.entries()) found.set(id, docs[at] ?? null)
        }
        await Promise.all([read(drafts, 'draft'), read(published, 'published')])
        return ids.map((id) => found.get(id) ?? null)
      },
      this.#cacheSize,
    )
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
    const fallback = await this.#fallback()
    return fallback.full(await fallback.byType(type))
  }

  /** The store returns whole documents, and so does everything read through this source. */
  async full(docs: StoredDocument[]): Promise<StoredDocument[]> {
    return docs
  }

  async versions(doc: StoredDocument): Promise<StoredDocument[]> {
    if (doc._translationKey === undefined) return [doc]
    const result = await this.#store.query?.({
      from: doc._type,
      where: { _translationKey: doc._translationKey },
      perspective: this.#perspective,
    })
    if (!result || result === Unsupported) {
      const fallback = await this.#fallback()
      return fallback.full(await fallback.versions(doc))
    }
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
    if (!result || result === Unsupported) {
      const fallback = await this.#fallback()
      return fallback.full(await fallback.referrers(id, type, field, def))
    }
    return result.documents
  }
}
