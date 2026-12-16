/**
 * The typed query builder (spec section 05). It only builds the JSON query
 * form and infers the result type. Running the query is the job of whoever
 * supplies the executor: the HTTP client, or core in-process.
 */
import type { Perspective } from '../document.js'
import type { DefaultContext, IsUnion, LocaleOf, OutputContext, TypeName } from '../schema/infer.js'
import type { AnySchema } from '../schema/schema.js'
import type {
  AggregateForm,
  LocaleForm,
  OrderByForm,
  Query,
  QueryResponse,
  ReferencedByForm,
  SelectForm,
  WhereForm,
} from './form.js'
import type {
  AggregateOrderKey,
  AggregateResultRow,
  AggregateSpec,
  CheckSelect,
  DeepPartial,
  QueryRow,
  ReferencedBy,
  ReferencedByOptions,
  SelectHint,
  SortableField,
  Where,
} from './typed.js'

/** Runs a JSON query. Supplied by a client or by core. */
export type QueryExecutor = (query: Query) => Promise<QueryResponse>

export interface LocaleOptions<S extends AnySchema> {
  /** Locales tried before the default locale, or `false` for no fallback at all. */
  fallback?: readonly LocaleOf<S>[] | false
  /** Lists only: add fallback versions of documents with no version in this locale. */
  includeFallback?: boolean
}

type LocaleMode<O> = O extends { fallback: false } ? 'strict' : 'fallback'

/** The row type of a builder in its current state. */
export type BuilderRow<
  S extends AnySchema,
  N extends string,
  Sel,
  C extends OutputContext,
  P extends boolean,
> = P extends true ? DeepPartial<QueryRow<S, N, Sel, C>> : QueryRow<S, N, Sel, C>

export interface QueryPage<Row> {
  items: Row[]
  count?: number
  cursor?: string
}

/** Turn `Date` values into the stored datetime form and drop `undefined`. */
function toJson(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(toJson)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = toJson(item)
    return out
  }
  return value
}

/**
 * A query being built. Immutable: every method returns a new builder.
 * Awaiting it runs the query and returns the rows.
 */
export class QueryBuilder<
  S extends AnySchema,
  N extends TypeName<S>,
  Sel = undefined,
  C extends OutputContext = DefaultContext,
  P extends boolean = false,
> implements PromiseLike<Array<BuilderRow<S, N, Sel, C, P>>>
{
  readonly #execute: QueryExecutor
  readonly #query: Query

  constructor(execute: QueryExecutor, query: Query) {
    this.#execute = execute
    this.#query = query
  }

  #next(change: Partial<Query>): any {
    return new QueryBuilder(this.#execute, { ...this.#query, ...change })
  }

  /** Filter. Several calls combine with `and`. */
  where(filter: Where<S, N>): QueryBuilder<S, N, Sel, C, P> {
    const next = toJson(filter) as WhereForm
    const current = this.#query.where
    return this.#next({ where: current ? { $and: [current, next] } : next })
  }

  /**
   * Choose what comes back. The result type contains exactly what is selected.
   * `'*': true` selects every field at that level.
   */
  select<const NewSel extends SelectHint<S, N>>(
    selection: NewSel & CheckSelect<S, N, NewSel>,
  ): QueryBuilder<S, N, NewSel, C, P> {
    return this.#next({ select: toJson(selection) as SelectForm })
  }

  /** Order by a sortable scalar field. Several calls add tie-breakers. */
  orderBy(field: SortableField<S, N>, direction: 'asc' | 'desc' = 'asc'): QueryBuilder<S, N, Sel, C, P> {
    const entry: OrderByForm = { field: field as string, direction }
    return this.#next({ orderBy: [...(this.#query.orderBy ?? []), entry] })
  }

  limit(count: number): QueryBuilder<S, N, Sel, C, P> {
    return this.#next({ limit: count })
  }

  offset(count: number): QueryBuilder<S, N, Sel, C, P> {
    const { cursor: _cursor, ...rest } = this.#query
    return new QueryBuilder(this.#execute, { ...rest, offset: count })
  }

  /** Continue from the cursor of a previous page. */
  cursor(cursor: string): QueryBuilder<S, N, Sel, C, P> {
    const { offset: _offset, ...rest } = this.#query
    return new QueryBuilder(this.#execute, { ...rest, cursor })
  }

  /**
   * Read in one locale. Localised fields collapse to one value and
   * document-localised types return that locale's versions. With
   * `fallback: false` the result types widen, because nothing is guaranteed.
   */
  locale<const O extends LocaleOptions<S> = {}>(
    code: LocaleOf<S>,
    options?: O,
  ): QueryBuilder<S, N, Sel, { loc: LocaleMode<O>; raw: C['raw'] }, P> {
    const locale: LocaleForm = { code }
    if (options?.fallback !== undefined)
      locale.fallback = options.fallback === false ? false : [...options.fallback]
    if (options?.includeFallback !== undefined) locale.includeFallback = options.includeFallback
    return this.#next({ locale })
  }

  /** `published` by default. Does not change the result type. See `.partial()`. */
  perspective(perspective: Perspective): QueryBuilder<S, N, Sel, C, P> {
    return this.#next({ perspective })
  }

  /** Full text search, when the store declares it. */
  search(term: string): QueryBuilder<S, N, Sel, C, P> {
    return this.#next({ search: term })
  }

  /** Return asset fields as stored instead of resolved. */
  raw(): QueryBuilder<S, N, Sel, { loc: C['loc']; raw: true }, P> {
    return this.#next({ raw: true })
  }

  /**
   * Type every user field as optional, at every depth. For preview code that
   * wants to be strict about drafts that are still incomplete.
   */
  partial(): QueryBuilder<S, N, Sel, C, true> {
    return this.#next({})
  }

  /** The JSON query form this builder stands for. */
  toJSON(): Query {
    return structuredClone(this.#query)
  }

  /**
   * Count and sum the matching documents, by group or over all of them,
   * instead of returning them. One type only. Drops any `select`, order and
   * paging set so far: order and page the groups on the result.
   */
  aggregate<const A extends AggregateSpec<S, N>>(
    spec: IsUnion<N> extends true ? never : A,
  ): AggregateBuilder<AggregateResultRow<S, N, A>, AggregateOrderKey<A>> {
    const {
      select: _select,
      orderBy: _orderBy,
      limit: _limit,
      offset: _offset,
      cursor: _cursor,
      count: _count,
      raw: _raw,
      stega: _stega,
      richText: _richText,
      ...rest
    } = this.#query
    return new AggregateBuilder(this.#execute, { ...rest, aggregate: toJson(spec) as AggregateForm })
  }

  /** Run the query and return rows with the cursor and, if asked for, the total count. */
  async page(options: { count?: boolean } = {}): Promise<QueryPage<BuilderRow<S, N, Sel, C, P>>> {
    const query = options.count ? { ...this.#query, count: true } : this.#query
    return (await this.#execute(query)) as QueryPage<BuilderRow<S, N, Sel, C, P>>
  }

  /** The first match, or `null`. */
  async first(): Promise<BuilderRow<S, N, Sel, C, P> | null> {
    const response = await this.#execute({ ...this.#query, limit: 1 })
    return (response.items[0] ?? null) as BuilderRow<S, N, Sel, C, P> | null
  }

  /** One document by id, or `null`. */
  async byId(id: string): Promise<BuilderRow<S, N, Sel, C, P> | null> {
    const where: WhereForm = this.#query.where ? { $and: [this.#query.where, { _id: id }] } : { _id: id }
    const response = await this.#execute({ ...this.#query, where, limit: 1 })
    return (response.items[0] ?? null) as BuilderRow<S, N, Sel, C, P> | null
  }

  /** The number of matches, ignoring paging. */
  async count(): Promise<number> {
    const { select: _select, orderBy: _orderBy, offset: _offset, cursor: _cursor, ...rest } = this.#query
    const response = await this.#execute({ ...rest, limit: 0, count: true })
    return response.count ?? 0
  }

  // biome-ignore lint/suspicious/noThenProperty: a query is awaitable by design
  then<R1 = Array<BuilderRow<S, N, Sel, C, P>>, R2 = never>(
    onfulfilled?: ((rows: Array<BuilderRow<S, N, Sel, C, P>>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.#execute(this.#query)
      .then((response) => response.items as Array<BuilderRow<S, N, Sel, C, P>>)
      .then(onfulfilled, onrejected)
  }
}

/**
 * An aggregate query being built: the groups and figures of `.aggregate()`.
 * Immutable like the query builder. Awaiting it returns the rows.
 */
export class AggregateBuilder<Row, Key extends string> implements PromiseLike<Row[]> {
  readonly #execute: QueryExecutor
  readonly #query: Query

  constructor(execute: QueryExecutor, query: Query) {
    this.#execute = execute
    this.#query = query
  }

  #next(change: Partial<Query>): AggregateBuilder<Row, Key> {
    return new AggregateBuilder(this.#execute, { ...this.#query, ...change })
  }

  /**
   * Order the groups by `count`, a grouped field as `group.<field>`, or a
   * measure such as `sum.<field>`. Several calls add tie-breakers. Groups
   * otherwise come in the order of their keys.
   */
  orderBy(key: Key, direction: 'asc' | 'desc' = 'asc'): AggregateBuilder<Row, Key> {
    return this.#next({ orderBy: [...(this.#query.orderBy ?? []), { field: key, direction }] })
  }

  /** How many groups a page holds. 1000 unless set. */
  limit(count: number): AggregateBuilder<Row, Key> {
    return this.#next({ limit: count })
  }

  offset(count: number): AggregateBuilder<Row, Key> {
    const { cursor: _cursor, ...rest } = this.#query
    return new AggregateBuilder(this.#execute, { ...rest, offset: count })
  }

  /** Continue from the cursor of a previous page. */
  cursor(cursor: string): AggregateBuilder<Row, Key> {
    const { offset: _offset, ...rest } = this.#query
    return new AggregateBuilder(this.#execute, { ...rest, cursor })
  }

  /** The JSON query form this builder stands for. */
  toJSON(): Query {
    return structuredClone(this.#query)
  }

  /** Run the query and return the rows with the cursor of the next page, if there is one. */
  async page(): Promise<{ items: Row[]; cursor?: string }> {
    const { items, cursor } = await this.#execute(this.#query)
    return cursor === undefined ? { items: items as Row[] } : { items: items as Row[], cursor }
  }

  // biome-ignore lint/suspicious/noThenProperty: a query is awaitable by design
  then<R1 = Row[], R2 = never>(
    onfulfilled?: ((rows: Row[]) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.#execute(this.#query)
      .then((response) => response.items as Row[])
      .then(onfulfilled, onrejected)
  }
}

export interface QueryDefaults {
  locale?: LocaleForm
  perspective?: Perspective
  /** Mark strings with where they came from, for a preview page. */
  stega?: boolean
}

export interface QueryApi<S extends AnySchema, C extends OutputContext = DefaultContext> {
  /** Start a query on one type, or on several with the result as a union on `_type`. */
  from<const N extends TypeName<S>>(type: N | readonly N[]): QueryBuilder<S, N, undefined, C>
}

/**
 * Make the entry point of the typed builder for schema `S`.
 *
 * `C` is the output context the defaults imply. A client created with a
 * default locale passes `{ loc: 'fallback'; raw: false }`.
 */
export function createQueryApi<S extends AnySchema, C extends OutputContext = DefaultContext>(
  execute: QueryExecutor,
  defaults: QueryDefaults = {},
): QueryApi<S, C> {
  return {
    from(type: string | readonly string[]) {
      const query: Query = { from: typeof type === 'string' ? type : [...type] }
      if (defaults.locale) query.locale = defaults.locale
      if (defaults.perspective) query.perspective = defaults.perspective
      if (defaults.stega) query.stega = true
      return new QueryBuilder(execute, query) as any
    },
  }
}

/**
 * A reverse lookup for use inside `select`, under any name: the documents of
 * `type` whose reference field `field` points at the document being selected.
 *
 * The type, the field and the options are checked against the schema at the
 * `select` call, so a field that cannot point at the queried type is a
 * compile error there.
 */
export function referencedBy<
  const T extends string,
  const F extends string,
  const O extends ReferencedByOptions = {},
>(type: T, field: F, options?: O): ReferencedBy<T, F, O> {
  const form: ReferencedByForm = { type, field }
  if (options?.where) form.where = toJson(options.where) as WhereForm
  if (options?.select) form.select = toJson(options.select) as SelectForm
  if (options?.orderBy) form.orderBy = [{ field: options.orderBy[0], direction: options.orderBy[1] ?? 'asc' }]
  if (options?.limit !== undefined) form.limit = options.limit
  if (options?.count) form.count = true
  return { $referencedBy: form }
}
