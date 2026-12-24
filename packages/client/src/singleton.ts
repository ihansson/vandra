import type {
  AnySchema,
  BuilderRow,
  CheckSelect,
  DefaultContext,
  OutputContext,
  Perspective,
  Query,
  QueryBuilder,
  SelectHint,
  TypeName,
} from '@vandracms/core'

/**
 * A singleton read: `vandra.singleton('settings')`. Awaiting it returns the
 * document or `null`. It takes the same selection as a query.
 */
export class SingletonQuery<
  S extends AnySchema,
  N extends TypeName<S>,
  Sel = undefined,
  C extends OutputContext = DefaultContext,
  P extends boolean = false,
> implements PromiseLike<BuilderRow<S, N, Sel, C, P> | null>
{
  readonly #builder: QueryBuilder<S, N, Sel, C, P>

  constructor(builder: QueryBuilder<S, N, Sel, C, P>) {
    this.#builder = builder
  }

  select<const NewSel extends SelectHint<S, N>>(
    selection: NewSel & CheckSelect<S, N, NewSel>,
  ): SingletonQuery<S, N, NewSel, C, P> {
    return new SingletonQuery(
      this.#builder.select(selection as never) as unknown as QueryBuilder<S, N, NewSel, C, P>,
    )
  }

  /** `published` by default. */
  perspective(perspective: Perspective): SingletonQuery<S, N, Sel, C, P> {
    return new SingletonQuery(this.#builder.perspective(perspective))
  }

  /** Return asset fields as stored instead of resolved. */
  raw(): SingletonQuery<S, N, Sel, { loc: C['loc']; raw: true }, P> {
    return new SingletonQuery(this.#builder.raw())
  }

  /** Type every user field as optional, for preview code reading drafts. */
  partial(): SingletonQuery<S, N, Sel, C, true> {
    return new SingletonQuery(this.#builder.partial())
  }

  /** The JSON query form this read sends. */
  toJSON(): Query {
    return { ...this.#builder.toJSON(), limit: 1 }
  }

  // biome-ignore lint/suspicious/noThenProperty: a singleton read is awaitable by design
  then<R1 = BuilderRow<S, N, Sel, C, P> | null, R2 = never>(
    onfulfilled?: ((row: BuilderRow<S, N, Sel, C, P> | null) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.#builder.first().then(onfulfilled, onrejected)
  }
}
