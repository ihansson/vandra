/**
 * The compile-time half of queries: filters, selections and result types
 * computed from the schema (spec section 05).
 */
import type { SystemFields } from '../document.js'
import type { PortableTextBlock } from '../portable-text.js'
import type {
  DocSystemFields,
  FieldsOf,
  IsLocalizedType,
  IsPresent,
  IsUnion,
  LocaleOf,
  MemberFields,
  OutputContext,
  Simplify,
  TypeName,
  WholeDoc,
  WholeFields,
  WholeUnion,
  WholeValue,
} from '../schema/infer.js'
import type { AnySchema } from '../schema/schema.js'
import type { DatePart } from './form.js'

type KeyField = { _key: string }
type SystemKey = keyof SystemFields | '_locale' | '_translationKey'

// ---------------------------------------------------------------------------
// Where
// ---------------------------------------------------------------------------

type DateInput = string | Date

interface Exists {
  exists?: boolean
}
interface Equality<T> extends Exists {
  eq?: T
  ne?: T
  in?: readonly T[]
  nin?: readonly T[]
}
interface Comparison<T> extends Equality<T> {
  lt?: T
  lte?: T
  gt?: T
  gte?: T
}
interface StringOps<T> extends Comparison<T> {
  contains?: string
  startsWith?: string
}

interface WhereByKind<S extends AnySchema, T, Deep extends boolean> {
  string: T | StringOps<T>
  number: T | Comparison<T>
  boolean: T | Equality<T>
  datetime: DateInput | Comparison<DateInput>
  date: DateInput | Comparison<DateInput>
  enum: T | Equality<T>
  json: Exists
  object: FieldsWhere<S, T, Deep>
  array: ArrayWhere<T>
  union: Exists
  reference: Deep extends true ? string | ReferenceWhere<S, T> : string | { _id?: string | Equality<string> }
  asset: Exists
  richText: Exists
}

type ArrayWhere<I> = I extends { '~kind': infer K; '~t': infer T }
  ? K extends 'string' | 'number' | 'boolean' | 'enum' | 'datetime' | 'date'
    ? Exists & { contains?: T }
    : K extends 'reference'
      ? Exists & { contains?: string }
      : Exists
  : Exists

type FieldWhere<S extends AnySchema, Fd, Deep extends boolean> = Fd extends {
  '~kind': infer K
  '~t': infer T
}
  ? K extends keyof WhereByKind<S, T, Deep>
    ? WhereByKind<S, T, Deep>[K]
    : never
  : never

type FieldsWhere<S extends AnySchema, F, Deep extends boolean> = {
  [K in keyof F]?: FieldWhere<S, F[K], Deep>
}

interface SystemWhere<N> {
  _id?: string | Equality<string>
  _type?: N | Equality<N>
  _rev?: string | Equality<string>
  _createdAt?: DateInput | Comparison<DateInput>
  _updatedAt?: DateInput | Comparison<DateInput>
  _updatedBy?: string | Equality<string>
  _locale?: string | Equality<string>
  _translationKey?: string | Equality<string>
}

/** A filter through a reference, on the target's own fields. One level deep. */
type ReferenceWhere<S extends AnySchema, T> = T extends any
  ? FieldsWhere<S, FieldsOf<S, T>, false> & SystemWhere<T>
  : never

/**
 * A filter on documents of type `N`. Keys must be fields of the type and
 * operators must fit the field.
 */
export type Where<S extends AnySchema, N extends TypeName<S>> = N extends any
  ? FieldsWhere<S, FieldsOf<S, N>, true> &
      SystemWhere<N> & {
        $and?: readonly Where<S, N>[]
        $or?: readonly Where<S, N>[]
        $not?: Where<S, N>
        /** Draft perspective only, at the top level: documents with unpublished changes, or without. */
        _status?: 'draft' | 'published'
      }
  : never

/** Fields a query can be ordered by: sortable scalars and the system timestamps. */
export type SortableField<S extends AnySchema, N extends TypeName<S>> =
  | {
      [K in keyof FieldsOf<S, N>]: FieldsOf<S, N>[K] extends {
        '~kind': 'string' | 'number' | 'boolean' | 'datetime' | 'date' | 'enum'
      }
        ? K
        : never
    }[keyof FieldsOf<S, N>]
  | '_id'
  | '_createdAt'
  | '_updatedAt'

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

/** Top-level fields of `N` of these kinds that are not localised. */
type PlainFieldOf<S extends AnySchema, N extends TypeName<S>, Kinds> = {
  [K in keyof FieldsOf<S, N>]: FieldsOf<S, N>[K] extends { '~kind': Kinds; '~loc': false } ? K : never
}[keyof FieldsOf<S, N>] &
  string

type SystemDate = '_createdAt' | '_updatedAt'

/** Fields an aggregate can group by: scalars, single references and the system timestamps. */
export type GroupableField<S extends AnySchema, N extends TypeName<S>> =
  | PlainFieldOf<S, N, 'string' | 'number' | 'boolean' | 'datetime' | 'date' | 'enum' | 'reference'>
  | SystemDate

/** Fields an aggregate can group by year, month or day. */
export type DateField<S extends AnySchema, N extends TypeName<S>> =
  PlainFieldOf<S, N, 'datetime' | 'date'> | SystemDate

/** Fields `sum`, `avg`, `min` and `max` take. */
export type NumberField<S extends AnySchema, N extends TypeName<S>> = PlainFieldOf<S, N, 'number'>

/** What `.aggregate()` takes: the JSON form's `aggregate`, checked against the schema. */
export interface AggregateSpec<S extends AnySchema, N extends TypeName<S>> {
  groupBy?: ReadonlyArray<GroupableField<S, N> | { field: DateField<S, N>; by: DatePart }>
  sum?: ReadonlyArray<NumberField<S, N>>
  avg?: ReadonlyArray<NumberField<S, N>>
  min?: ReadonlyArray<NumberField<S, N>>
  max?: ReadonlyArray<NumberField<S, N>>
}

type GroupName<E> = E extends string ? E : E extends { field: infer F extends string } ? F : never

/** A group key's type: what the field holds, a reference's id, or a date part, and `null` unless required. */
type GroupKeyValue<S extends AnySchema, N extends TypeName<S>, E> = E extends { by: DatePart }
  ? E extends { field: infer F }
    ? string | (F extends SystemDate ? never : NullUnlessRequired<FieldsOf<S, N>[F & keyof FieldsOf<S, N>]>)
    : never
  : E extends SystemDate
    ? string
    : E extends keyof FieldsOf<S, N>
      ? FieldGroupValue<FieldsOf<S, N>[E]> | NullUnlessRequired<FieldsOf<S, N>[E]>
      : never

type NullUnlessRequired<Fd> = Fd extends { '~req': true } ? never : null

type FieldGroupValue<Fd> = Fd extends { '~kind': 'reference' | 'datetime' | 'date' }
  ? string
  : Fd extends { '~t': infer T }
    ? T
    : never

type Entries<A> = A extends { groupBy: ReadonlyArray<infer E> } ? E : never
type Listed<A, M extends string> = A extends { [K in M]: ReadonlyArray<infer F extends string> } ? F : never

type MeasureRows<A> = (Listed<A, 'sum'> extends never ? {} : { sum: { [F in Listed<A, 'sum'>]: number } }) &
  (Listed<A, 'avg'> extends never ? {} : { avg: { [F in Listed<A, 'avg'>]: number | null } }) &
  (Listed<A, 'min'> extends never ? {} : { min: { [F in Listed<A, 'min'>]: number | null } }) &
  (Listed<A, 'max'> extends never ? {} : { max: { [F in Listed<A, 'max'>]: number | null } })

/** One row of an aggregate query on `N`, from the spec given to `.aggregate()`. */
export type AggregateResultRow<S extends AnySchema, N extends TypeName<S>, A> = Simplify<
  {
    group: Simplify<{ [E in Entries<A> as GroupName<E>]: GroupKeyValue<S, N, E> }>
    count: number
  } & MeasureRows<A>
>

/** What the groups of an aggregate can be ordered by: paths into its rows. */
export type AggregateOrderKey<A> =
  | 'count'
  | `group.${GroupName<Entries<A>>}`
  | `sum.${Listed<A, 'sum'>}`
  | `avg.${Listed<A, 'avg'>}`
  | `min.${Listed<A, 'min'>}`
  | `max.${Listed<A, 'max'>}`

// ---------------------------------------------------------------------------
// Reverse references
// ---------------------------------------------------------------------------

declare const REFERENCED_BY: unique symbol

/**
 * Options for `referencedBy`. They are checked against the schema where the
 * result is used in a `select`, since that is where the schema is known.
 */
export interface ReferencedByOptions {
  where?: Record<string, unknown>
  select?: Record<string, unknown>
  orderBy?: readonly [field: string, direction?: 'asc' | 'desc']
  limit?: number
  count?: boolean
}

/** The value `referencedBy()` returns: the JSON form plus its types. */
export interface ReferencedBy<T extends string = string, F extends string = string, O = {}> {
  $referencedBy: import('./form.js').ReferencedByForm
  readonly [REFERENCED_BY]?: { type: T; field: F; options: O }
}

/** The reference fields of type `T` that can point at a document of type `N`. */
export type ReferenceFieldsTo<S extends AnySchema, T, N> = {
  [K in keyof FieldsOf<S, T>]: FieldsOf<S, T>[K] extends { '~kind': infer Kind; '~t': infer To }
    ? Kind extends 'reference'
      ? N extends To
        ? K
        : never
      : Kind extends 'array'
        ? To extends { '~kind': 'reference'; '~t': infer ItemTo }
          ? N extends ItemTo
            ? K
            : never
          : never
        : never
    : never
}[keyof FieldsOf<S, T>]

// ---------------------------------------------------------------------------
// Selection: what may be written
// ---------------------------------------------------------------------------

/**
 * The selection shape offered for completion on documents of type `N`. It
 * lists known keys only. `CheckSelect` is what rejects unknown ones.
 */
export type SelectHint<S extends AnySchema, N> =
  IsUnion<N> extends true
    ? { '*'?: true } & { [T in N & string]?: true | SelectHint<S, T> }
    : { '*'?: true } & { [K in keyof FieldsOf<S, N>]?: FieldSelectHint<S, FieldsOf<S, N>[K]> } & {
        [K in SystemKey]?: true
      } & { [alias: string]: unknown } // room for `referencedBy` under any name

/**
 * `_key` and `_type` of a list item or union member. They are always
 * returned, so selecting them is allowed and changes nothing.
 */
type ItemSystemKey = '_key' | '_type'

type FieldsSelectHint<S extends AnySchema, F> = { '*'?: true } & {
  [K in keyof F]?: FieldSelectHint<S, F[K]>
} & {
  [K in ItemSystemKey]?: true
}

type UnionSelectHint<S extends AnySchema, M> = { '*'?: true } & {
  [Tag in keyof M]?: true | FieldsSelectHint<S, MemberFields<M[Tag]>>
}

type FieldSelectHint<S extends AnySchema, Fd> = Fd extends { '~kind': infer K; '~t': infer T }
  ? K extends keyof SelectHintByKind<S, T>
    ? true | SelectHintByKind<S, T>[K]
    : true
  : true

interface SelectHintByKind<S extends AnySchema, T> {
  object: FieldsSelectHint<S, T>
  array: T extends { '~kind': infer K; '~t': infer IT }
    ? K extends 'object' | 'union' | 'reference'
      ? SelectHintByKind<S, IT>[K]
      : never
    : never
  union: UnionSelectHint<S, T>
  reference: SelectHint<S, T>
  richText: UnionSelectHint<
    S,
    (T extends { blocks: infer B } ? B : {}) & (T extends { annotations: infer A } ? A : {})
  >
}

/**
 * Validates a selection `Sel` against documents of type `N`. Valid entries
 * map to themselves and invalid ones to `never`, so the error appears on the
 * offending key.
 */
export type CheckSelect<S extends AnySchema, N, Sel> =
  IsUnion<N> extends true
    ? { [K in keyof Sel]: K extends '*' ? true : K extends N ? CheckDocOrTrue<S, K, Sel[K]> : never }
    : {
        [K in keyof Sel]: K extends '*'
          ? true
          : K extends keyof FieldsOf<S, N>
            ? CheckField<S, FieldsOf<S, N>[K], Sel[K]>
            : K extends SystemKey
              ? true
              : Sel[K] extends ReferencedBy<infer T, infer F, infer O>
                ? CheckReferencedBy<S, N, T, F, O, Sel[K]>
                : never
      }

type CheckDocOrTrue<S extends AnySchema, N, V> = V extends true ? true : CheckSelect<S, N, V>

type CheckReferencedBy<S extends AnySchema, N, T, F, O, Self> =
  T extends TypeName<S>
    ? F extends ReferenceFieldsTo<S, T, N>
      ? O extends { select: infer Sel }
        ? Sel extends CheckSelect<S, T, Sel>
          ? Self
          : { $referencedBy: { select: CheckSelect<S, T, Sel> } }
        : Self
      : { $referencedBy: { field: ReferenceFieldsTo<S, T, N> } }
    : { $referencedBy: { type: TypeName<S> } }

type CheckFields<S extends AnySchema, F, V> = V extends true
  ? true
  : {
      [K in keyof V]: K extends '*'
        ? true
        : K extends keyof F
          ? CheckField<S, F[K], V[K]>
          : K extends ItemSystemKey
            ? true
            : never
    }

type CheckUnion<S extends AnySchema, M, V> = {
  [K in keyof V]: K extends '*' ? true : K extends keyof M ? CheckFields<S, MemberFields<M[K]>, V[K]> : never
}

type CheckField<S extends AnySchema, Fd, V> = V extends true
  ? true
  : Fd extends { '~kind': infer K; '~t': infer T }
    ? K extends keyof CheckByKind<S, T, V>
      ? CheckByKind<S, T, V>[K]
      : never
    : never

interface CheckByKind<S extends AnySchema, T, V> {
  object: CheckFields<S, T, V>
  array: T extends { '~kind': infer K; '~t': infer IT }
    ? K extends 'object' | 'union' | 'reference'
      ? CheckByKind<S, IT, V>[K]
      : never
    : never
  union: CheckUnion<S, T, V>
  reference: CheckSelect<S, T, V>
  richText: CheckUnion<
    S,
    (T extends { blocks: infer B } ? B : {}) & (T extends { annotations: infer A } ? A : {}),
    V
  >
}

// ---------------------------------------------------------------------------
// Selection: what comes back
// ---------------------------------------------------------------------------

/** Keys of `Sel` other than the wildcard. */
type HasStar<Sel> = '*' extends keyof Sel ? true : false

type SelectedFields<S extends AnySchema, F, Sel, C extends OutputContext> = Sel extends true
  ? WholeFields<S, F, C>
  : Simplify<
      (HasStar<Sel> extends true ? Omit<WholeFields<S, F, C>, keyof Sel> : {}) & {
        -readonly [K in keyof Sel & keyof F as IsPresent<F[K], C> extends true ? K : never]: SelectedValue<
          S,
          F[K],
          Sel[K],
          C
        >
      } & {
        -readonly [K in keyof Sel & keyof F as IsPresent<F[K], C> extends true ? never : K]?: SelectedValue<
          S,
          F[K],
          Sel[K],
          C
        >
      }
    >

type SelectedValue<S extends AnySchema, Fd, V, C extends OutputContext> = V extends true
  ? WholeValue<S, Fd, C>
  : Fd extends { '~loc': true }
    ? C['loc'] extends 'none'
      ? { [L in LocaleOf<S>]?: SelectedBase<S, Fd, V, C> }
      : SelectedBase<S, Fd, V, C>
    : SelectedBase<S, Fd, V, C>

type SelectedBase<S extends AnySchema, Fd, V, C extends OutputContext> = Fd extends {
  '~kind': infer K
  '~t': infer T
  '~weak': infer W
}
  ? K extends keyof SelectedByKind<S, T, V, C, W>
    ? SelectedByKind<S, T, V, C, W>[K]
    : never
  : never

interface SelectedByKind<S extends AnySchema, T, V, C extends OutputContext, W> {
  object: SelectedFields<S, T, V, C>
  array: Array<SelectedItem<S, T, V, C>>
  union: SelectedUnion<S, T, V, C, {}>
  reference: SelectedReference<S, T, V, C, W>
  richText: Array<
    | PortableTextBlock<SelectedUnion<S, T extends { annotations: infer A } ? A : {}, V, C, KeyField>>
    | SelectedUnion<S, T extends { blocks: infer B } ? B : {}, V, C, KeyField>
  >
}

type SelectedItem<S extends AnySchema, I, V, C extends OutputContext> = I extends {
  '~kind': infer K
  '~t': infer T
  '~weak': infer W
}
  ? K extends 'object'
    ? Simplify<KeyField & SelectedFields<S, T, V, C>>
    : K extends 'union'
      ? SelectedUnion<S, T, V, C, KeyField>
      : K extends 'reference'
        ? SelectedReference<S, T, V, C, W>
        : never
  : never

/** Tags that are neither listed nor covered by a wildcard are left out. */
type SelectedUnion<S extends AnySchema, M, V, C extends OutputContext, Extra> = {
  [Tag in keyof M]: Tag extends keyof V
    ? Simplify<Extra & { _type: Tag } & SelectedFields<S, MemberFields<M[Tag]>, V[Tag], C>>
    : HasStar<V> extends true
      ? WholeUnion<S, Pick<M, Tag>, C, Extra>
      : never
}[keyof M]

type AnyLocalized<S extends AnySchema, T> = true extends (T extends any ? IsLocalizedType<S, T> : never)
  ? true
  : false

/**
 * An expanded reference. It can be `null` when the reference is weak, or when
 * fallback is off and the target type is localised per document.
 */
type SelectedReference<S extends AnySchema, T, V, C extends OutputContext, W> =
  | QueryRow<S, T & string, V, C>
  | (W extends true ? null : never)
  | (C['loc'] extends 'strict' ? (AnyLocalized<S, T> extends true ? null : never) : never)

type SelectedSystem<S extends AnySchema, N, Sel> = Pick<
  DocSystemFields<S, N>,
  keyof Sel & keyof DocSystemFields<S, N>
>

type SelectedAliases<S extends AnySchema, Sel, C extends OutputContext> = {
  -readonly [K in keyof Sel as Sel[K] extends ReferencedBy<any, any, any>
    ? K
    : never]: Sel[K] extends ReferencedBy<infer T, any, infer O>
    ? O extends { count: true }
      ? number
      : Array<QueryRow<S, T, O extends { select: infer RSel } ? RSel : undefined, C>>
    : never
}

type SelectedDoc<S extends AnySchema, N, Sel, C extends OutputContext> = Simplify<
  (HasStar<Sel> extends true ? Omit<WholeDoc<S, N, C>, keyof Sel> : {}) &
    SelectedSystem<S, N, Sel> &
    SelectedFields<S, FieldsOf<S, N>, Omit<Sel, '*'>, C> &
    SelectedAliases<S, Sel, C>
>

/**
 * One result row for a query on type or types `N` with selection `Sel`.
 *
 * - No selection: whole documents, a union on `_type` when `N` is several types.
 * - One type: exactly the selected fields.
 * - Several types: the selection is keyed by type name and every row carries `_type`.
 */
export type QueryRow<S extends AnySchema, N extends string, Sel, C extends OutputContext> = [Sel] extends [
  undefined | true,
]
  ? N extends any
    ? WholeDoc<S, N, C>
    : never
  : IsUnion<N> extends true
    ? N extends any
      ? N extends keyof Sel
        ? Sel[N & keyof Sel] extends true
          ? WholeDoc<S, N, C>
          : Simplify<{ _type: N } & SelectedDoc<S, N, Sel[N & keyof Sel], C>>
        : HasStar<Sel> extends true
          ? WholeDoc<S, N, C>
          : never
      : never
    : SelectedDoc<S, N, Sel, C>

type KeepKey = '_id' | '_type' | '_key' | '_ref'

/**
 * `.partial()`: every user field optional at every depth, with the keys that
 * unions narrow on kept required.
 */
export type DeepPartial<T> = T extends readonly (infer U)[]
  ? Array<DeepPartial<U>>
  : T extends object
    ? Simplify<
        { [K in keyof T as K extends KeepKey ? K : never]: T[K] } & {
          [K in keyof T as K extends KeepKey ? never : K]?: DeepPartial<T[K]>
        }
      >
    : T
