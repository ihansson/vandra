/**
 * The query engine (spec sections 05 and 06). It checks a JSON query against
 * the schema, lets the store run it when the store can, and otherwise answers
 * it from an in-memory index. Either way it then shapes the rows itself:
 * selection, locale rules, references, reverse references and assets.
 */
import type { AssetUrlResolver } from '../asset-urls.js'
import type { Perspective, StoredDocument } from '../document.js'
import { isVandraError, VandraError } from '../errors.js'
import type { QueryExecutor } from '../query/builder.js'
import type { Query, QueryResponse, SelectForm, WhereForm } from '../query/form.js'
import type { AnySchema } from '../schema/schema.js'
import { type AssetStore, type DocumentStore, Unsupported } from '../store.js'
import { type CheckOptions, planQuery, type QueryPlan } from './check.js'
import { pickVersions } from './locale.js'
import { fieldsOf, Shaper } from './shape.js'
import { DocumentIndex, type IndexOptions, OverlaySource, type Source, StoreSource } from './source.js'
import { isObj, type Obj, typeOf } from './util.js'
import { type CompiledWhere, compileWhere, type FindTargets, type MatchEnv } from './where.js'

/**
 * The read half of an access policy, already bound to the actor (spec section
 * 08). `true` allows the type, `false` hides it, and a filter in the `where`
 * form limits which of its documents can be read.
 */
export type ReadRule = (type: string, context: { perspective: Perspective }) => boolean | WhereForm

export interface QueryEngineOptions extends CheckOptions {
  schema: AnySchema
  store: DocumentStore
  /** Gives asset fields their URLs. Without one, a query that returns an asset must be raw. */
  assets?: AssetStore
  /** Where an asset's file is fetched from. Defaults to the asset store's `url`. */
  assetUrl?: AssetUrlResolver
  /**
   * Whether a document passes complete validation. Used in the draft
   * perspective to mark rows `_incomplete`. Without it nothing is marked.
   */
  isComplete?: (doc: StoredDocument) => boolean | Promise<boolean>
  /** How the index for stores without `query` is kept. Lean by default. */
  index?: IndexOptions
}

export interface ExecuteOptions {
  /** Applied to the queried types and to every document reached through them. */
  read?: ReadRule
  /**
   * Narrows the draft perspective: only these documents are shown as their
   * draft copy, and every other document as its published copy, or not at all
   * when it has none. A store that runs queries is asked for the published
   * copies, and the engine puts these drafts among them.
   */
  draftIds?: ReadonlySet<string>
  /** A preview token, added to asset URLs that go through the server's route. */
  previewToken?: string
}

export interface QueryEngine {
  /** Check a query without running it. Returns it normalised, or throws `invalid_query`. */
  check(query: unknown): Query
  execute(query: Query, options?: ExecuteOptions): Promise<QueryResponse>
  /** An executor for `createQueryApi`, the typed builder. */
  executor(options?: ExecuteOptions): QueryExecutor
  /**
   * Tell the engine that documents changed, for stores that cannot `watch`.
   * With no ids, everything is read again.
   */
  invalidate(ids?: Iterable<string>): void
  /**
   * Every document that holds a reference to `id` anywhere inside it, from
   * the index's reference edges. No permissions are applied. Undefined when
   * the index cannot be sure it has seen every write to the store, in which
   * case the caller has to read the documents itself.
   */
  referencing(
    id: string,
    perspective: Perspective,
  ): Promise<Array<{ doc: StoredDocument; draft: boolean }> | undefined>
  close(): void
}

/** Every string inside a document's own fields, lowercased, for the basic text match. */
function textOf(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value.toLowerCase())
  else if (Array.isArray(value)) for (const item of value) textOf(item, out)
  else if (isObj(value))
    for (const [key, item] of Object.entries(value)) if (!key.startsWith('_')) textOf(item, out)
}

const SEARCH_BATCH = 200

/**
 * How many targets a filter through a reference may match and still be handed
 * to the store as a list of ids. Past this the index answers, which reads the
 * store once and not a long list on every query.
 */
const MAX_TARGETS = 1000

/** Thrown when a filter through a reference cannot be turned into ids, so the index has to answer. */
class Unresolved extends Error {}

/** The plain query behind an aggregate one: every matching document, in no set order. */
function documentsOf(query: Query): Query {
  const {
    aggregate: _aggregate,
    orderBy: _orderBy,
    limit: _limit,
    offset: _offset,
    cursor: _cursor,
    ...rest
  } = query
  return rest
}

function selectFor(plan: QueryPlan, type: string): SelectForm | true | undefined {
  const select = plan.query.select
  if (!plan.multi || select === undefined) return select ?? true
  const own = Object.hasOwn(select, type) ? (select[type] as SelectForm | true) : undefined
  return own ?? (select['*'] === true ? true : undefined)
}

export function createQueryEngine(options: QueryEngineOptions): QueryEngine {
  const { schema, store } = options
  store.bind?.({ schema })
  const index = new DocumentIndex(store, schema, options.index)

  /** Text search over documents the engine already holds. */
  async function search(
    docs: StoredDocument[],
    plan: QueryPlan,
    perspective: Perspective,
    source: Source,
    /** False when the documents are not exactly one of the store's perspectives. */
    useStore = true,
  ) {
    const term = plan.query.search ?? ''
    if (useStore && store.capabilities.search && store.search) {
      const ids = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < 20; page++) {
        const result = await store.search(term, {
          types: plan.types,
          perspective,
          limit: 500,
          ...(plan.locale ? { locale: plan.locale.code } : {}),
          ...(cursor ? { cursor } : {}),
        })
        for (const hit of result.hits) ids.add(hit.id)
        cursor = result.cursor
        if (!cursor) break
      }
      return docs.filter((doc) => ids.has(doc._id))
    }
    const words = term.toLowerCase().split(/\s+/).filter(Boolean)
    // The text of a document is mostly in the values a lean index leaves out,
    // so the whole documents are read, a few at a time.
    const found: StoredDocument[] = []
    for (let start = 0; start < docs.length; start += SEARCH_BATCH) {
      const batch = docs.slice(start, start + SEARCH_BATCH)
      for (const [at, doc] of (await source.full(batch)).entries()) {
        const text: string[] = []
        textOf(doc, text)
        if (words.every((word) => text.some((part) => part.includes(word)))) found.push(batch[at]!)
      }
    }
    return found
  }

  async function execute(input: Query, opts: ExecuteOptions = {}): Promise<QueryResponse> {
    const plan = planQuery(schema, input, options)
    const { query, order, locale } = plan
    // A store without drafts has only published copies, so the draft perspective reads those.
    const perspective: Perspective =
      plan.perspective === 'draft' && store.capabilities.drafts ? 'draft' : 'published'

    // Read rules, by type.
    const readers = new Map<string, CompiledWhere | boolean>()
    const reader = (type: string): CompiledWhere | boolean => {
      let rule = readers.get(type)
      if (rule !== undefined) return rule
      const answer = opts.read ? opts.read(type, { perspective: plan.perspective }) : true
      if (typeof answer === 'boolean') rule = answer
      else
        try {
          rule = compileWhere(schema, type, answer, { locale, path: ['access', type] })
        } catch (error) {
          if (!isVandraError(error)) throw error
          throw new VandraError(
            'internal',
            `The read rule for "${type}" returned a filter that does not fit the type: ${error.message}`,
            error.path ? { path: error.path } : {},
          )
        }
      readers.set(type, rule)
      return rule
    }

    let source!: Source
    const stored: MatchEnv = { target: (id) => source.peek(id) }
    const visible = (doc: StoredDocument): boolean => {
      const rule = reader(doc._type)
      return typeof rule === 'boolean' ? rule : rule.match(doc, stored)
    }
    /** Filters see through references only to documents the caller may read. */
    const env: MatchEnv = {
      target(id) {
        const doc = source.peek(id)
        return doc && visible(doc) ? doc : undefined
      },
    }
    const loadTargets = async (docs: StoredDocument[], where: CompiledWhere | boolean) => {
      if (typeof where === 'object' && where.needsTargets)
        await source.load(docs.flatMap((doc) => where.targets(doc)))
    }
    const readable = async (docs: StoredDocument[]): Promise<StoredDocument[]> => {
      if (!opts.read) return docs
      for (const type of new Set(docs.map((doc) => doc._type)))
        await loadTargets(
          docs.filter((doc) => doc._type === type),
          reader(type),
        )
      return docs.filter(visible)
    }
    const matching = async (docs: StoredDocument[], where: CompiledWhere): Promise<StoredDocument[]> => {
      await loadTargets(docs, where)
      if (opts.read && where.needsTargets) {
        // The targets' own read rules may look through references too.
        const targets = docs.flatMap((doc) => where.targets(doc).map((id) => source.peek(id)))
        await readable(targets.filter((doc) => doc !== undefined))
      }
      return docs.filter((doc) => where.match(doc, env))
    }

    const narrowed = perspective === 'draft' ? opts.draftIds : undefined
    const fallback = async (): Promise<Source> =>
      narrowed
        ? new OverlaySource(await index.source('published'), await index.source('draft'), narrowed)
        : index.source(perspective)
    const storeSource = (): Source =>
      narrowed
        ? new OverlaySource(
            new StoreSource(store, 'published', () => index.source('published')),
            new StoreSource(store, 'draft', () => index.source('draft')),
            narrowed,
          )
        : new StoreSource(store, perspective, fallback)
    const types = plan.types.filter((type) => selectFor(plan, type) !== undefined && reader(type) !== false)

    let docs: StoredDocument[] | undefined
    let total: number | undefined
    let cursor: string | undefined

    /** What the store is asked for. With `narrowed` that is the published copies, and `overlaid` stand in front of them. */
    const asked: Perspective = narrowed ? 'published' : perspective
    let overlaid: StoredDocument[] = []
    const behindOverlay = (): WhereForm[] =>
      overlaid.length > 0 ? [{ _id: { nin: overlaid.map((doc) => doc._id) } }] : []
    const every = (parts: WhereForm[]): WhereForm | undefined =>
      parts.length > 1 ? { $and: parts } : parts[0]

    /**
     * The ids a filter through a reference stands for: the documents of the
     * target type that pass it and, unless the filter is itself a read rule,
     * that the caller may read.
     */
    const targetsFor =
      (guarded: boolean): FindTargets =>
      async (type, target) => {
        const rule = guarded ? reader(type) : true
        if (rule === false) return []
        const parts = [target.form, ...behindOverlay()]
        if (typeof rule === 'object') parts.push(await rule.resolve(targetsFor(false)))
        const result = await store.query!({
          from: type,
          where: every(parts)!,
          perspective: asked,
          // A target is filtered as it is, not swapped for its version in the locale.
          ...(query.locale && !typeOf(schema, type)?.localized ? { locale: query.locale } : {}),
          limit: MAX_TARGETS + 1,
        })
        if (result === Unsupported || result.documents.length > MAX_TARGETS) throw new Unresolved()
        const drafts = overlaid.filter((doc) => doc._type === type && target.match(doc, stored))
        if (typeof rule === 'object') await loadTargets(drafts, rule)
        return [
          ...result.documents,
          ...drafts.filter((doc) => typeof rule !== 'object' || rule.match(doc, stored)),
        ].map((doc) => doc._id)
      }

    /** Ask the store. Leaves `docs` unset when it cannot answer. Returns the groups of an aggregate it ran itself. */
    const askStore = async (types: string[]): Promise<QueryResponse | undefined> => {
      source = storeSource()
      if (narrowed)
        overlaid = (await store.get([...narrowed], { perspective: 'draft' })).filter((doc) => doc !== null)
      const { _status: _, ...content } = query.where ?? {}
      const deep = types.some((type) => plan.where?.get(type)?.needsTargets)
      /** What one type has to pass. A filter through a reference is resolved for each type on its own. */
      const partsOf = async (type: string): Promise<WhereForm[]> => {
        const rule = reader(type)
        const [own, access] = await Promise.all([
          deep ? plan.where!.get(type)!.resolve(targetsFor(true)) : undefined,
          // Access rules travel inside the query, so the store enforces them itself.
          typeof rule === 'object' ? rule.resolve(targetsFor(false)) : undefined,
        ])
        return [own, access].filter((part) => part !== undefined)
      }
      const perType = await Promise.all(types.map(partsOf))
      const parts: WhereForm[] = [...(!deep && Object.keys(content).length > 0 ? [content] : [])]
      if (types.length === 1) parts.push(...perType[0]!)
      else if (perType.some((own) => own.length > 0))
        parts.push({
          $or: types.map((type, at) =>
            perType[at]!.length > 0 ? { $and: [{ _type: type }, ...perType[at]!] } : { _type: type },
          ),
        })
      const where = every([...parts, ...behindOverlay()])
      const { where: _where, ...rest } = query
      const pushed: Query = { ...rest, from: types.length === 1 ? types[0]! : types, perspective: asked }
      // `_status` stays at the top level of the pushed filter, where a store looks for it.
      if (where || plan.status) pushed.where = { ...where, ...(plan.status ? { _status: plan.status } : {}) }
      if (plan.aggregate && store.capabilities.aggregate && overlaid.length === 0) {
        const result = await store.query!(pushed)
        if (result !== Unsupported && Array.isArray(result.groups)) {
          const response: QueryResponse = { items: result.groups }
          if (result.cursor !== undefined) response.cursor = result.cursor
          return response
        }
      }
      // The drafts put among the rows can move the page, so it is cut here.
      const { offset, ...unpaged } = pushed
      const cutHere = overlaid.length > 0 && !plan.aggregate
      if (cutHere && offset && pushed.limit !== undefined) unpaged.limit = pushed.limit + offset
      // A store that cannot group is asked for the documents, and core groups them.
      const result = await store.query!(plan.aggregate ? documentsOf(pushed) : cutHere ? unpaged : pushed)
      if (result === Unsupported) return
      let rows = result.documents
      total = result.count
      cursor = result.cursor
      if (overlaid.length > 0) {
        await source.load(overlaid.map((doc) => doc._id))
        let drafts: StoredDocument[] = []
        for (const type of types) {
          let list = await readable(overlaid.filter((doc) => doc._type === type))
          if (locale && typeOf(schema, type)?.localized) list = pickVersions(schema, list, locale)
          const where = plan.where?.get(type)
          drafts.push(...(where ? await matching(list, where) : list))
        }
        if (total !== undefined) total += drafts.length
        if (!plan.aggregate && query.cursor !== undefined)
          drafts = drafts.filter(order.after(query.cursor, ['cursor']))
        rows = [...rows, ...drafts]
        if (!plan.aggregate) {
          rows.sort(order.compare)
          const more = cursor !== undefined
          if (offset) rows = rows.slice(offset)
          cursor = undefined
          if (query.limit !== undefined && (more || rows.length > query.limit)) {
            rows = rows.slice(0, query.limit)
            const last = rows.at(-1)
            if (last) cursor = order.cursorAfter(last)
          }
        }
      }
      if (plan.perspective === 'draft' && !plan.aggregate) await source.load(rows.map((doc) => doc._id))
      docs = rows
      return
    }

    // A store is only asked about the types the filter fits, so it never has to judge that.
    const fits = plan.where ? types.filter((type) => plan.where!.has(type)) : types
    const localized = fits.filter((type) => typeOf(schema, type)?.localized)
    // The locale rule picks a version among the documents the caller may read, and
    // only then is the filter applied. A store applies the whole pushed filter
    // after picking, which is the same thing unless a read rule is a filter. And it
    // picks among its own copies, so not when some drafts stand in front of them.
    const picksHere =
      locale?.includeFallback === true &&
      (narrowed ? localized.length > 0 : localized.some((type) => typeof reader(type) === 'object'))
    // A store's search and its `_status` know nothing of which drafts are shown.
    const mixes = narrowed !== undefined && (query.search !== undefined || plan.status !== undefined)
    if (store.capabilities.query && store.query && fits.length === 0) {
      source = storeSource()
      docs = []
      total = 0
    } else if (store.capabilities.query && store.query && !picksHere && !mixes) {
      try {
        const grouped = await askStore(fits)
        if (grouped) return grouped
      } catch (error) {
        if (!(error instanceof Unresolved)) throw error
      }
    }

    if (!docs) {
      source = await fallback()
      docs = []
      for (const type of types) {
        let list = await readable(await source.byType(type))
        if (locale && typeOf(schema, type)?.localized) list = pickVersions(schema, list, locale)
        if (plan.where) {
          const where = plan.where.get(type)
          list = where ? await matching(list, where) : []
        }
        if (plan.status) {
          const drafts = plan.status === 'draft'
          list = list.filter((doc) => source.isDraft(doc._id) === drafts)
        }
        docs.push(...list)
      }
      if (plan.aggregate) return plan.aggregate.run(docs)
      if (query.search !== undefined) docs = await search(docs, plan, perspective, source, !narrowed)
      total = docs.length
      docs.sort(order.compare)
      if (query.cursor !== undefined) docs = docs.filter(order.after(query.cursor, ['cursor']))
      else if (query.offset) docs = docs.slice(query.offset)
      if (query.limit !== undefined && docs.length > query.limit) {
        docs = docs.slice(0, query.limit)
        const last = docs.at(-1)
        if (last) cursor = order.cursorAfter(last)
      }
    }

    if (plan.aggregate) return plan.aggregate.run(docs)

    const shaper = new Shaper({
      schema,
      source,
      locale,
      raw: query.raw === true,
      markdown: query.richText === 'markdown',
      stega: query.stega === true,
      assets: options.assets,
      ...(options.assetUrl
        ? {
            assetUrl: opts.previewToken
              ? (asset, published) => options.assetUrl!(asset, published, opts.previewToken)
              : options.assetUrl,
          }
        : {}),
      readable,
      matching,
    })
    const page = docs
    // The rows are shaped from whole documents. Only the documents on this page are read.
    const marking = plan.perspective === 'draft' && options.isComplete !== undefined
    const whole = new Map<StoredDocument, StoredDocument>()
    await Promise.all(
      [...new Set(page.map((doc) => doc._type))].map(async (type) => {
        const ofType = page.filter((doc) => doc._type === type)
        const fields = marking ? undefined : fieldsOf(selectFor(plan, type) ?? true)
        for (const [at, doc] of (await source.full(ofType, fields)).entries()) whole.set(ofType[at]!, doc)
      }),
    )
    const items = await Promise.all(
      page.map(async (lean) => {
        const doc = whole.get(lean) ?? lean
        const select = selectFor(plan, doc._type) ?? true
        let row: Obj = await shaper.doc(doc, select)
        if (plan.multi && select !== true) row = { _type: doc._type, ...row }
        if (plan.perspective === 'draft') {
          row._status = source.isDraft(doc._id) ? 'draft' : 'published'
          if (options.isComplete && !(await options.isComplete(doc))) row._incomplete = true
        }
        return row
      }),
    )

    const response: QueryResponse = { items }
    if (query.count) response.count = total ?? items.length
    if (cursor !== undefined) response.cursor = cursor
    return response
  }

  return {
    check: (query) => planQuery(schema, query, options).query,
    execute,
    executor:
      (opts = {}) =>
      (query) =>
        execute(query, opts),
    invalidate: (ids) => index.invalidate(ids),
    async referencing(id, perspective) {
      if (!store.referencing) return index.tracksStore ? index.referencing(id, perspective) : undefined
      const published = (await store.referencing(id, { perspective: 'published' })).map((doc) => ({
        doc,
        draft: false,
      }))
      if (perspective !== 'draft' || !store.capabilities.drafts) return published
      const drafts = await store.referencing(id, { perspective: 'draft' })
      // A published copy counts only where no draft copy stands in front of it.
      const covered = await store.get(
        published.map(({ doc }) => doc._id),
        { perspective: 'draft' },
      )
      return [
        ...drafts.map((doc) => ({ doc, draft: true })),
        ...published.filter((_entry, at) => !covered[at]),
      ]
    },
    close: () => index.close(),
  }
}
