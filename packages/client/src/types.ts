/**
 * Write and read operation types narrowed by the schema. Core types the
 * built-in operations for any schema, so document fields there are
 * `Record<string, unknown>`. Here they are the fields of the named type.
 */
import type {
  AnySchema,
  ASSET_TYPE,
  AssetDoc,
  BuiltinInput,
  BuiltinName,
  BuiltinOutput,
  Doc,
  DocInput,
  DraftStatusFields,
  IsLocalizedType,
  LocaleOf,
  Path,
  PathSegment,
  StoredDocument,
  TypeName,
} from '@vandracms/core'

/** Types `documents.create` accepts: every type except assets, which are uploaded. */
export type CreatableType<S extends AnySchema> = Exclude<TypeName<S>, typeof ASSET_TYPE>

/** Types localised per document, which have translations. */
export type LocalizedTypeName<S extends AnySchema> = {
  [N in TypeName<S>]: IsLocalizedType<S, N> extends true ? N : never
}[TypeName<S>]

/** A stored document of type `N`, or any stored document when `N` is not given. */
export type DocOf<S extends AnySchema, N> = [N] extends [never] ? StoredDocument : Doc<S, N & TypeName<S>>

type Defined<T> = Exclude<T, undefined>
type ItemOf<V> = V extends readonly (infer I)[] ? I : never
type Position = { before?: string; after?: string }
/** A path that goes below a top-level field. Its value is not checked by the compiler. */
type DeepPath<K extends string> = [K, PathSegment, ...Path]

type FieldSteps<F, K extends keyof F & string> =
  | { set: { path: [K]; value: Defined<F[K]>; expect?: Defined<F[K]> | null } }
  | { unset: { path: [K]; expect?: Defined<F[K]> | null } }
  | ([ItemOf<Defined<F[K]>>] extends [never]
      ? never
      :
          | { insert: { path: [K]; value: ItemOf<Defined<F[K]>> } & Position }
          | { move: { path: [K]; key: string } & Position }
          | { remove: { path: [K]; key: string; expect?: ItemOf<Defined<F[K]>> } })

type DeepSteps<K extends string> =
  | { set: { path: DeepPath<K>; value: unknown; expect?: unknown } }
  | { unset: { path: DeepPath<K>; expect?: unknown } }
  | { insert: { path: DeepPath<K>; value: unknown } & Position }
  | { move: { path: DeepPath<K>; key: string } & Position }
  | { remove: { path: DeepPath<K>; key: string; expect?: unknown } }

/**
 * A patch step on a document of type `N`. A path of one field name checks the
 * value against that field. A longer path checks only its first segment.
 */
export type TypedPatchStep<S extends AnySchema, N extends TypeName<S>> = {
  [K in keyof DocInput<S, N> & string]-?: FieldSteps<DocInput<S, N>, K>
}[keyof DocInput<S, N> & string] extends infer Steps
  ? Steps | DeepSteps<keyof DocInput<S, N> & string>
  : never

/** Patch steps for type `N`, or untyped steps when `N` is not given. */
export type PatchStepsFor<S extends AnySchema, N> = [N] extends [never]
  ? BuiltinInput<'documents.patch'>['patch']
  : TypedPatchStep<S, N & TypeName<S>>[]

type WithDocument<O, D> = Omit<O, 'document'> & { document: D }

export type CreateInput<S extends AnySchema, N extends CreatableType<S>> = {
  type: N
  /** Leave out for a generated id. A singleton always has its fixed id. */
  id?: string
  document?: DocInput<S, N>
  dryRun?: boolean
} & (IsLocalizedType<S, N> extends true
  ? { /** Defaults to the default locale. */ locale?: LocaleOf<S> }
  : { locale?: never })

/**
 * The `type` of a call that names a document by id. Giving it types the
 * fields and the result, and the server refuses a document of another type.
 * Left out, the call is untyped. With an explicit type argument it is required.
 */
export type TypeOf<N> = { type?: N } & ([N] extends [never] ? {} : { type: N })

export type GetInput<N> = TypeOf<N> & Omit<BuiltinInput<'documents.get'>, 'type'>

export type RestoreInput<N> = TypeOf<N> & Omit<BuiltinInput<'documents.restore'>, 'type'>

export type CreateTranslationInput<S extends AnySchema, N> = TypeOf<N> & {
  id: string
  locale: LocaleOf<S>
  newId?: string
  document?: [N] extends [never] ? Record<string, unknown> : DocInput<S, N & TypeName<S>>
  richText?: BuiltinInput<'documents.createTranslation'>['richText']
  dryRun?: boolean
}

/** Which document a patch changes, and how. */
export type PatchTarget<N> = TypeOf<N> & {
  id: string
  ifRev?: string
  richText?: BuiltinInput<'documents.patch'>['richText']
  dryRun?: boolean
}

export type PatchInput<S extends AnySchema, N> = PatchTarget<N> & { patch: PatchStepsFor<S, N> }

/** The fields a patch builder names: those of type `N`, or any name when untyped. */
type FieldsOf<S extends AnySchema, N> = [N] extends [never]
  ? Record<string, unknown>
  : Required<DocInput<S, N & TypeName<S>>>

type Expect<V> = { expect?: Defined<V> | null }

/**
 * Builds patch steps: `(p) => p.set('title', 'Hello again')`. A field name
 * checks the value against that field. A deep path (`setIn`) is checked by
 * the server, as the spec says compile-time checking of deep paths is not
 * attempted.
 */
export interface PatchBuilder<S extends AnySchema, N> {
  set<K extends keyof FieldsOf<S, N> & string>(
    field: K,
    value: Defined<FieldsOf<S, N>[K]>,
    options?: Expect<FieldsOf<S, N>[K]>,
  ): this
  unset<K extends keyof FieldsOf<S, N> & string>(field: K, options?: Expect<FieldsOf<S, N>[K]>): this
  insert<K extends keyof FieldsOf<S, N> & string>(
    field: K,
    value: ItemOf<Defined<FieldsOf<S, N>[K]>>,
    position?: Position,
  ): this
  move<K extends keyof FieldsOf<S, N> & string>(field: K, key: string, position: Position): this
  /** `expect` is the item as you last saw it, so a remove does not drop an item someone else has since changed. */
  remove<K extends keyof FieldsOf<S, N> & string>(
    field: K,
    key: string,
    options?: { expect?: ItemOf<Defined<FieldsOf<S, N>[K]>> },
  ): this
  setIn(path: Path, value: unknown, options?: { expect?: unknown }): this
  unsetIn(path: Path, options?: { expect?: unknown }): this
  insertIn(path: Path, value: unknown, position?: Position): this
  moveIn(path: Path, key: string, position: Position): this
  removeIn(path: Path, key: string, options?: { expect?: unknown }): this
  /** The steps built so far. */
  readonly steps: PatchStepsFor<S, N>
}

/**
 * The `documents.*` operations. `create` takes the type in its input. `get`,
 * `patch`, `restore` and `createTranslation` name a document by id, so they
 * take the type as `type`: it types the fields and the result, and the
 * server refuses a document of another type.
 */
export interface DocumentsApi<S extends AnySchema> {
  query(input: BuiltinInput<'documents.query'>): Promise<BuiltinOutput<'documents.query'>>
  get<N extends TypeName<S> = never>(
    input: GetInput<N>,
  ): Promise<{ document: (DocOf<S, N> & DraftStatusFields) | null }>
  create<N extends CreatableType<S>>(
    input: CreateInput<S, N>,
  ): Promise<WithDocument<BuiltinOutput<'documents.create'>, Doc<S, N>>>
  createTranslation<N extends LocalizedTypeName<S> = never>(
    input: CreateTranslationInput<S, N>,
  ): Promise<WithDocument<BuiltinOutput<'documents.createTranslation'>, DocOf<S, N>>>
  patch<N extends TypeName<S> = never>(
    input: PatchInput<S, N>,
  ): Promise<WithDocument<BuiltinOutput<'documents.patch'>, DocOf<S, N>>>
  /** The same, with the steps built by a callback: `patch({ type: 'post', id }, (p) => p.set('title', 'Hi'))`. */
  patch<N extends TypeName<S> = never>(
    target: PatchTarget<N>,
    build: (p: PatchBuilder<S, N>) => unknown,
  ): Promise<WithDocument<BuiltinOutput<'documents.patch'>, DocOf<S, N>>>
  patchMany(input: BuiltinInput<'documents.patchMany'>): Promise<BuiltinOutput<'documents.patchMany'>>
  validate(input: BuiltinInput<'documents.validate'>): Promise<BuiltinOutput<'documents.validate'>>
  publish(input: BuiltinInput<'documents.publish'>): Promise<BuiltinOutput<'documents.publish'>>
  unpublish(input: BuiltinInput<'documents.unpublish'>): Promise<BuiltinOutput<'documents.unpublish'>>
  discardDraft(
    input: BuiltinInput<'documents.discardDraft'>,
  ): Promise<BuiltinOutput<'documents.discardDraft'>>
  delete(input: BuiltinInput<'documents.delete'>): Promise<BuiltinOutput<'documents.delete'>>
  history(input: BuiltinInput<'documents.history'>): Promise<BuiltinOutput<'documents.history'>>
  restore<N extends TypeName<S> = never>(
    input: RestoreInput<N>,
  ): Promise<WithDocument<BuiltinOutput<'documents.restore'>, DocOf<S, N>>>
  /** The documents that reference a document or an asset, anywhere inside them. */
  usedBy(input: BuiltinInput<'documents.usedBy'>): Promise<BuiltinOutput<'documents.usedBy'>>
  /** Where a document is shown on the site, with a preview token. Only on a server whose config has `preview`. */
  preview(input: BuiltinInput<'documents.preview'>): Promise<BuiltinOutput<'documents.preview'>>
}

/** The `assets.*` operations, with the asset document typed by the schema's asset fields. */
export interface AssetsApi<S extends AnySchema> {
  /**
   * Upload a file as `body` (bytes, a Blob or a stream) or as `base64`.
   * Over HTTP a `body` is streamed to `PUT /v1/assets`.
   */
  upload(
    input: BuiltinInput<'assets.upload'>,
  ): Promise<Omit<BuiltinOutput<'assets.upload'>, 'asset'> & { asset: AssetDoc<S> }>
  /** Step one of a direct upload. Only where the asset store takes direct uploads. */
  requestUpload(
    input: BuiltinInput<'assets.requestUpload'>,
  ): Promise<Omit<BuiltinOutput<'assets.requestUpload'>, 'asset'> & { asset?: AssetDoc<S> }>
  /** Step two of a direct upload, once the file is at the URL from `requestUpload`. */
  completeUpload(
    input: BuiltinInput<'assets.completeUpload'>,
  ): Promise<Omit<BuiltinOutput<'assets.completeUpload'>, 'asset'> & { asset: AssetDoc<S> }>
  get(
    input: BuiltinInput<'assets.get'>,
  ): Promise<Omit<BuiltinOutput<'assets.get'>, 'asset'> & { asset: (AssetDoc<S> & DraftStatusFields) | null }>
}

type Namespace<P extends string> = {
  [N in BuiltinName as N extends `${P}.${infer Rest}` ? Rest : never]: {} extends BuiltinInput<N>
    ? (input?: BuiltinInput<N>) => Promise<BuiltinOutput<N>>
    : (input: BuiltinInput<N>) => Promise<BuiltinOutput<N>>
}

export type SchemaApi = Namespace<'schema'>
export type SystemApi = Namespace<'system'>
export type ActorsApi = Namespace<'actors'>
