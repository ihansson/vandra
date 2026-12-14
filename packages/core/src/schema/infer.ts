/**
 * Type inference from a schema value (spec section 04).
 *
 * The rules that keep this fast:
 * - Field types are read by indexed access on phantom properties (`F['~kind']`),
 *   not by pattern matching with `infer`.
 * - Kinds are dispatched through an interface lookup, whose members are only
 *   evaluated for the kind actually asked for.
 * - References carry the target's name, so nothing is computed for a
 *   referenced type until a query selects into it.
 * - No template literal types and no path strings.
 */
import type {
  AssetRef,
  AssetTypeName,
  LocaleSystemFields,
  Ref,
  ResolvedAssetBase,
  SystemFields,
} from '../document.js'
import type { PortableTextBlock } from '../portable-text.js'
import type { AnySchema } from './schema.js'

export type Simplify<T> = { [K in keyof T]: T[K] } & {}

export type IsUnion<T, U = T> = [T] extends [never]
  ? false
  : T extends any
    ? [U] extends [T]
      ? false
      : true
    : never

// ---------------------------------------------------------------------------
// Reading a schema
// ---------------------------------------------------------------------------

/** Every type name in the schema, including plugin types and `vandra.asset`. */
export type TypeName<S extends AnySchema> = keyof S['types'] & string
/** The schema's locale codes. `never` when none are declared. */
export type LocaleOf<S extends AnySchema> = S['~locale']
export type FieldsOf<S extends AnySchema, N> = N extends keyof S['types'] ? S['types'][N]['fields'] : never
export type IsLocalizedType<S extends AnySchema, N> = N extends keyof S['types']
  ? S['types'][N]['localized'] extends true
    ? true
    : false
  : false
/** Names of the types declared `singleton: true`. */
export type SingletonName<S extends AnySchema> = {
  [N in TypeName<S>]: S['types'][N]['singleton'] extends true ? N : never
}[TypeName<S>]

// ---------------------------------------------------------------------------
// The output context
// ---------------------------------------------------------------------------

/**
 * How values are shaped on the way out.
 *
 * - `loc: 'none'` no locale was asked for. Localised fields are whole maps.
 * - `loc: 'fallback'` a locale with the default fallback chain, which always
 *   ends at the default locale. Required localised fields are present.
 * - `loc: 'strict'` a locale with `fallback: false`. The requested locale or
 *   nothing: localised fields may be missing and references to
 *   document-localised types may be `null`.
 * - `raw: true` asset fields are left as stored instead of resolved.
 */
export interface OutputContext {
  loc: 'none' | 'fallback' | 'strict'
  raw: boolean
}

/** Documents as stored: what `Doc` describes. */
export interface StoredContext {
  loc: 'none'
  raw: true
}

/** The default for queries: no locale, assets resolved. */
export interface DefaultContext {
  loc: 'none'
  raw: false
}

// ---------------------------------------------------------------------------
// Whole values (no selection)
// ---------------------------------------------------------------------------

type KeyField = { _key: string }

/** Whether a field's key is always present in output. */
export type IsPresent<Fd, C extends OutputContext> = Fd extends { '~req': true }
  ? Fd extends { '~loc': true }
    ? C['loc'] extends 'strict'
      ? false
      : true
    : true
  : false

/** The fields of an object or document, with nothing selected away. */
export type WholeFields<S extends AnySchema, F, C extends OutputContext> = Simplify<
  { -readonly [K in keyof F as IsPresent<F[K], C> extends true ? K : never]: WholeValue<S, F[K], C> } & {
    -readonly [K in keyof F as IsPresent<F[K], C> extends true ? never : K]?: WholeValue<S, F[K], C>
  }
>

/** One field's value, with localisation applied. */
export type WholeValue<S extends AnySchema, Fd, C extends OutputContext> = Fd extends { '~loc': true }
  ? C['loc'] extends 'none'
    ? { [L in LocaleOf<S>]?: WholeBase<S, Fd, C> }
    : WholeBase<S, Fd, C>
  : WholeBase<S, Fd, C>

type WholeBase<S extends AnySchema, Fd, C extends OutputContext> = Fd extends {
  '~kind': infer K
  '~t': infer T
}
  ? K extends keyof WholeByKind<S, T, C>
    ? WholeByKind<S, T, C>[K]
    : never
  : never

interface WholeByKind<S extends AnySchema, T, C extends OutputContext> {
  string: T
  number: T
  boolean: T
  datetime: T
  date: T
  enum: T
  json: T
  object: WholeFields<S, T, C>
  array: Array<WholeItem<S, T, C>>
  union: WholeUnion<S, T, C, {}>
  reference: Ref<T & string>
  asset: AssetValue<S, T, C>
  richText: Array<
    | PortableTextBlock<WholeUnion<S, T extends { annotations: infer A } ? A : {}, C, KeyField>>
    | WholeUnion<S, T extends { blocks: infer B } ? B : {}, C, KeyField>
  >
}

/** An item of an array. Objects in arrays carry `_key`. */
type WholeItem<S extends AnySchema, I, C extends OutputContext> = I extends {
  '~kind': infer K
  '~t': infer T
}
  ? K extends 'object'
    ? Simplify<KeyField & WholeFields<S, T, C>>
    : K extends 'union'
      ? WholeUnion<S, T, C, KeyField>
      : K extends 'reference'
        ? Ref<T & string> & KeyField
        : K extends 'asset'
          ? Simplify<KeyField & AssetValue<S, T, C>>
          : WholeBase<S, I, C>
  : never

/** A discriminated union on `_type`, one member per tag. */
export type WholeUnion<S extends AnySchema, M, C extends OutputContext, Extra> = {
  [Tag in keyof M]: Simplify<Extra & { _type: Tag } & WholeFields<S, MemberFields<M[Tag]>, C>>
}[keyof M]

export type MemberFields<Member> = Member extends { '~t': infer F } ? F : never

type AssetValue<S extends AnySchema, PerUse, C extends OutputContext> = C['raw'] extends true
  ? Simplify<AssetRef & WholeFields<S, PerUse, C>>
  : ResolvedAsset<S, PerUse, C>

/**
 * An asset field as queries return it: the reference, the URL from the asset
 * store, this use's fields, and the schema's extra asset fields.
 */
export type ResolvedAsset<
  S extends AnySchema,
  PerUse = {},
  C extends OutputContext = DefaultContext,
> = Simplify<ResolvedAssetBase & WholeFields<S, S['assetFields'], C> & WholeFields<S, PerUse, C>>

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export type DocSystemFields<S extends AnySchema, N> = SystemFields<N & string> &
  (IsLocalizedType<S, N> extends true ? LocaleSystemFields<LocaleOf<S>> : {})

/** A whole document of type `N` in output context `C`. */
export type WholeDoc<S extends AnySchema, N, C extends OutputContext> = Simplify<
  DocSystemFields<S, N> & WholeFields<S, FieldsOf<S, N>, C>
>

/**
 * The type of a stored document, inferred from the schema with no generated
 * files: `type Post = Doc<Schema, 'post'>`.
 *
 * Only the named type is computed. References stay as `Ref<'person'>` and
 * asset fields as stored. Query results resolve them. See `QueryRow`.
 */
export type Doc<S extends AnySchema, N extends TypeName<S>> = WholeDoc<S, N, StoredContext>

/** The asset document type, including the schema's `assetFields`. */
export type AssetDoc<S extends AnySchema> = WholeDoc<S, AssetTypeName, StoredContext>

/** A union of every document type in the schema, discriminated on `_type`. */
export type AnyDoc<S extends AnySchema> = { [N in TypeName<S>]: Doc<S, N> }[TypeName<S>]

/**
 * What `documents.create` accepts for a type: the user fields, with required
 * fields still optional because a draft may be incomplete.
 */
export type DocInput<S extends AnySchema, N extends TypeName<S>> = Partial<
  WholeFields<S, FieldsOf<S, N>, StoredContext>
>
