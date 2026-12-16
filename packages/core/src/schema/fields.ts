import { ASSET_USE_RESERVED, FIELD_NAME_PATTERN } from '../document.js'
import { VandraError } from '../errors.js'
import type { Condition } from './condition.js'

/**
 * The closed set of structural field types (spec section 03). Plugin field
 * types are named compositions of these.
 */
export type ScalarKind = 'string' | 'number' | 'boolean' | 'datetime' | 'date' | 'enum' | 'json'
export type FieldKind = ScalarKind | 'object' | 'array' | 'union' | 'reference' | 'asset' | 'richText'

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** The part of the Standard Schema interface Vandra uses for custom validators. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
  }
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | {
      readonly issues: ReadonlyArray<{
        readonly message: string
        readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
      }>
    }

export interface UniqueOptions {
  /** Other fields of the same type that the value is unique within. */
  scope?: readonly string[]
}

/** Options every field builder accepts. */
export interface FieldOptions {
  /** Help text in the Studio and parameter documentation for agents. */
  description?: string
  /** Presentation hints. Plain data, ignored by everything except the Studio. */
  studio?: Record<string, unknown>
}

/**
 * The runtime description of a field. This is what validation, the manifest
 * and the query engine read. It carries no TypeScript type information.
 */
export interface FieldDef {
  kind: FieldKind
  required: boolean
  localized: boolean
  /** References only: exempt from integrity checks. */
  weak: boolean
  unique?: { scope?: readonly string[] }
  default?: unknown | (() => unknown)
  min?: number
  max?: number
  validators?: readonly StandardSchemaV1[]
  /** Validators whose issues are warnings: reported, never blocking. */
  warnings?: readonly StandardSchemaV1[]
  /** Required at the complete level while this condition holds. The inferred type stays optional. */
  requiredWhen?: Condition
  description?: string
  studio?: Record<string, unknown>
  /** Set for plugin field types, for example `seo.group`. The Studio matches custom inputs on it. */
  typeName?: string

  /** enum */
  values?: readonly string[]
  /** object: its fields. asset: the per-use fields added by the schema. */
  fields?: FieldsRecord
  /** array */
  of?: AnyField
  /** union */
  members?: Record<string, AnyField>
  /** reference: the allowed target type names */
  to?: readonly string[]
  /** asset: a MIME pattern such as `image/*` */
  accept?: string
  /** richText */
  styles?: readonly string[]
  lists?: readonly string[]
  decorators?: readonly string[]
  annotations?: Record<string, AnyField>
  blocks?: Record<string, AnyField>
}

type DefaultValue<K extends FieldKind, T> = K extends 'datetime' | 'date'
  ? string | Date
  : K extends ScalarKind
    ? T
    : unknown

/**
 * A field definition. The five type parameters are what inference reads:
 *
 * - `K` the kind
 * - `T` the kind's payload: the value type for scalars, the fields for an
 *   object, the item field for an array, the members for a union, the target
 *   type names for a reference, the per-use fields for an asset, and the
 *   custom blocks and annotations for rich text
 * - `R` required, `L` localized, `W` weak
 *
 * Fields are immutable. Every modifier returns a new field.
 */
export class Field<
  K extends FieldKind = FieldKind,
  T = unknown,
  R extends boolean = false,
  L extends boolean = false,
  W extends boolean = false,
> {
  declare readonly '~kind': K
  declare readonly '~t': T
  declare readonly '~req': R
  declare readonly '~loc': L
  declare readonly '~weak': W

  readonly def: Readonly<FieldDef>

  constructor(def: FieldDef) {
    this.def = Object.freeze({ ...def })
  }

  private with(change: Partial<FieldDef>): any {
    return new Field({ ...this.def, ...change })
  }

  /** Must be present to publish. Makes the inferred type non-optional. */
  required(): Field<K, T, true, L, W> {
    return this.with({ required: true })
  }

  /** One value per locale, stored as `{ en: ..., de: ... }` in one document. */
  localized(): Field<K, T, R, true, W> {
    return this.with({ localized: true })
  }

  /** References only. Exempt from integrity checks, resolves to `T | null` in queries. */
  weak(this: Field<'reference', T, R, L, any>): Field<'reference', T, R, L, true> {
    return this.with({ weak: true })
  }

  /** Written into the document when it is created. Does not change the inferred type. */
  default(value: DefaultValue<K, T> | (() => DefaultValue<K, T>)): this {
    return this.with({ default: value })
  }

  /**
   * No other document of the type has the same value. On a document-localised
   * type the scope is the locale unless `scope` says otherwise.
   */
  unique(this: Field<ScalarKind | 'reference', any, any, any, any>, options: UniqueOptions = {}): this {
    return (this as Field<any, any, any, any, any>).with({
      unique: options.scope ? { scope: options.scope } : {},
    })
  }

  /** Minimum length for strings and arrays, minimum value for numbers. */
  min(this: Field<'string' | 'number' | 'array' | 'richText', any, any, any, any>, value: number): this {
    return (this as Field<any, any, any, any, any>).with({ min: value })
  }

  /** Maximum length for strings and arrays, maximum value for numbers. */
  max(this: Field<'string' | 'number' | 'array' | 'richText', any, any, any, any>, value: number): this {
    return (this as Field<any, any, any, any, any>).with({ max: value })
  }

  /** A custom validator from any Standard Schema library (Zod, Valibot, ArkType). */
  validate(schema: StandardSchemaV1): this {
    return this.with({ validators: [...(this.def.validators ?? []), schema] })
  }

  /**
   * A Standard Schema validator whose issues are warnings. It runs at the
   * complete level and never blocks a write or a publish.
   */
  warn(schema: StandardSchemaV1): this {
    return this.with({ warnings: [...(this.def.warnings ?? []), schema] })
  }

  /**
   * Required to publish while the condition holds, for example
   * `.requiredWhen({ linkKind: 'external' })`. The inferred type stays
   * optional, because the value may be absent. It cannot test `$role`.
   */
  requiredWhen(when: Condition): this {
    return this.with({ requiredWhen: when })
  }

  /**
   * Hide the field in the Studio, always or while the condition holds. A
   * presentation hint, stored as `studio.hidden`: it is not an access rule,
   * the API and agents can still write the field, and hiding never clears
   * a stored value.
   */
  hidden(when?: Condition): this {
    return this.with({ studio: { ...this.def.studio, hidden: when ?? true } })
  }

  /**
   * Show the field read-only in the Studio, always or while the condition
   * holds. A presentation hint, stored as `studio.readOnly`: it is not an
   * access rule, and the API and agents can still write the field.
   */
  readOnly(when?: Condition): this {
    return this.with({ studio: { ...this.def.studio, readOnly: when ?? true } })
  }

  describe(description: string): this {
    return this.with({ description })
  }

  studio(hints: Record<string, unknown>): this {
    return this.with({ studio: { ...this.def.studio, ...hints } })
  }
}

export type AnyField = Field<FieldKind, any, boolean, boolean, boolean>
export type FieldsRecord = { readonly [name: string]: AnyField }
export type ObjectField<F extends FieldsRecord = FieldsRecord> = Field<'object', F, boolean, boolean, boolean>
/** What an array may hold. Arrays of arrays are not allowed. */
export type ArrayItemField = Field<Exclude<FieldKind, 'array'>, any, boolean, boolean, boolean>
export type UnionMembers = { readonly [tag: string]: ObjectField<any> }

function base(kind: FieldKind, options: FieldOptions | undefined, extra: Partial<FieldDef> = {}): FieldDef {
  const def: FieldDef = { kind, required: false, localized: false, weak: false, ...extra }
  if (options?.description !== undefined) def.description = options.description
  if (options?.studio !== undefined) def.studio = options.studio
  return def
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', message)
}

/** Reject names core or the query form reserves. Exported for `defineType`. */
export function assertFieldNames(names: string[], where: string): void {
  for (const name of names) {
    if (name.startsWith('_'))
      invalid(`${where}: field "${name}" starts with "_", which is reserved for system fields.`)
    if (name.startsWith('$'))
      invalid(`${where}: field "${name}" starts with "$", which is reserved for the query form.`)
    if (!FIELD_NAME_PATTERN.test(name))
      invalid(
        `${where}: "${name}" is not a valid name. Use letters, digits and underscores, starting with a letter.`,
      )
  }
}

function assertObjectMembers(members: Record<string, AnyField>, where: string): void {
  assertFieldNames(Object.keys(members), where)
  for (const [tag, member] of Object.entries(members)) {
    if (!(member instanceof Field) || member.def.kind !== 'object')
      invalid(`${where}: member "${tag}" must be defined with f.object().`)
    if (tag === 'block' || tag === 'span')
      if (where.startsWith('f.richText')) invalid(`${where}: "${tag}" is reserved by Portable Text.`)
  }
}

export interface AssetFieldOptions<F extends FieldsRecord> extends FieldOptions {
  /**
   * A MIME pattern such as `image/*`, checked against the `mimeType` the
   * uploader declared. It keeps editors to the right kind of file, and is not
   * a security check: nothing verifies the declared type against the bytes.
   */
  accept?: string
  /** Per-use fields in addition to `alt`, `crop` and `hotspot`. */
  fields?: F
}

export interface RichTextOptions<B extends UnionMembers, A extends UnionMembers> extends FieldOptions {
  styles?: readonly string[]
  lists?: readonly string[]
  decorators?: readonly string[]
  /**
   * Annotations such as links, stored in a block's `markDefs`. Left out, the
   * field allows one: `link`, with a required string `href` (see
   * `defaultAnnotations`). Pass `{}` for none, or your own set, which then
   * replaces the default rather than adding to it.
   */
  annotations?: A
  /** Custom blocks. Each is defined, validated and typed like a union member. */
  blocks?: B
}

/** The schemes a link may use unless `linkHref` is told otherwise. */
export const LINK_SCHEMES: readonly string[] = ['http', 'https', 'mailto', 'tel']

/**
 * A validator for the address of a link. An address with no scheme (a path,
 * a fragment, a bare host) passes. One with a scheme passes only when the
 * scheme is listed, so content never carries `javascript:` or `data:` to the
 * sites that render it. The default link annotation uses it. Give your own
 * annotation the same check with `f.string().validate(linkHref())`.
 */
export function linkHref(options: { schemes?: readonly string[] } = {}): StandardSchemaV1<string> {
  const schemes = (options.schemes ?? LINK_SCHEMES).map((scheme) => scheme.toLowerCase())
  return {
    '~standard': {
      version: 1,
      vendor: 'vandra',
      validate(value) {
        if (typeof value !== 'string') return { value: value as string }
        // A browser ignores spaces and control characters when it looks for the scheme.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
        const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value.replace(/[\u0000-\u0020]/g, ''))?.[1]
        if (scheme === undefined || schemes.includes(scheme.toLowerCase())) return { value }
        return {
          issues: [
            {
              message: `A link cannot start with "${scheme}:". Use ${schemes.map((s) => `${s}:`).join(', ')} or a path on the site.`,
            },
          ],
        }
      },
    },
  }
}

/** The annotations a rich text field allows when it names none: a link with an `href`. */
export type DefaultAnnotations = {
  link: Field<'object', { href: Field<'string', string, true> }>
}

/**
 * The annotations `f.richText()` allows when it is given none: `link`, an
 * object with a required string `href`. Markdown writes it as an ordinary link.
 */
export function defaultAnnotations(): DefaultAnnotations {
  return { link: f.object({ href: f.string().required().validate(linkHref()) }) }
}

/**
 * The field builders.
 *
 * `NoInfer` on the return types of `asset` and `richText` matters: without it,
 * a call with no per-use fields or blocks, written inside `defineType`, takes
 * its type argument from the expected return type and infers `any`.
 */
export const f = {
  string(options?: FieldOptions): Field<'string', string> {
    return new Field(base('string', options))
  },
  number(options?: FieldOptions): Field<'number', number> {
    return new Field(base('number', options))
  },
  boolean(options?: FieldOptions): Field<'boolean', boolean> {
    return new Field(base('boolean', options))
  },
  /** Stored as a UTC ISO 8601 string, `YYYY-MM-DDTHH:mm:ss.sssZ`. */
  datetime(options?: FieldOptions): Field<'datetime', string> {
    return new Field(base('datetime', options))
  },
  /** A calendar date, `YYYY-MM-DD`, with no time zone. */
  date(options?: FieldOptions): Field<'date', string> {
    return new Field(base('date', options))
  },
  enum<const V extends readonly [string, ...string[]]>(
    values: V,
    options?: FieldOptions,
  ): Field<'enum', V[number]> {
    if (!Array.isArray(values) || values.length === 0) invalid('f.enum: at least one value is needed.')
    if (new Set(values).size !== values.length) invalid('f.enum: values must be unique.')
    return new Field(base('enum', options, { values: [...values] }))
  },
  /** Any JSON value. Opaque to queries. */
  json(options?: FieldOptions): Field<'json', JsonValue> {
    return new Field(base('json', options))
  },
  object<const F extends FieldsRecord>(fields: F, options?: FieldOptions): Field<'object', F> {
    assertFieldNames(Object.keys(fields), 'f.object')
    return new Field(base('object', options, { fields }))
  },
  array<I extends ArrayItemField>(of: I, options?: FieldOptions): Field<'array', I> {
    if (!(of instanceof Field)) invalid('f.array: pass the item field, for example f.array(f.string()).')
    if ((of.def.kind as FieldKind) === 'array')
      invalid('f.array: arrays of arrays are not supported. Wrap the inner array in f.object().')
    if (of.def.localized) invalid('f.array: localise the array, not its items.')
    return new Field(base('array', options, { of }))
  },
  /** A tagged choice of object shapes. Each stored value carries `_type` with its tag. */
  union<const M extends UnionMembers>(members: M, options?: FieldOptions): Field<'union', M> {
    if (Object.keys(members).length === 0) invalid('f.union: at least one member is needed.')
    assertObjectMembers(members, 'f.union')
    return new Field(base('union', options, { members }))
  },
  /**
   * A reference to one or more document types, named by string so that types
   * which reference each other still infer.
   */
  reference<const N extends string>(to: N | readonly N[], options?: FieldOptions): Field<'reference', N> {
    const targets = (typeof to === 'string' ? [to] : [...to]) as string[]
    if (targets.length === 0) invalid('f.reference: at least one target type is needed.')
    if (new Set(targets).size !== targets.length) invalid('f.reference: target types must be unique.')
    return new Field(base('reference', options, { to: targets }))
  },
  asset<const F extends FieldsRecord = {}>(options?: AssetFieldOptions<F>): Field<'asset', NoInfer<F>> {
    const fields = options?.fields ?? {}
    assertFieldNames(Object.keys(fields), 'f.asset')
    for (const name of Object.keys(fields))
      if ((ASSET_USE_RESERVED as readonly string[]).includes(name))
        invalid(`f.asset: "${name}" is a built-in per-use field and cannot be redefined.`)
    const extra: Partial<FieldDef> = { fields }
    if (options?.accept !== undefined) extra.accept = options.accept
    return new Field(base('asset', options, extra))
  },
  /**
   * Rich text, stored as Portable Text. Allows a `link` annotation unless
   * `annotations` is given.
   */
  richText<const B extends UnionMembers = {}, const A extends UnionMembers = DefaultAnnotations>(
    options?: RichTextOptions<B, A>,
  ): Field<'richText', { blocks: NoInfer<B>; annotations: NoInfer<A> }> {
    const blocks = options?.blocks ?? {}
    const annotations = options?.annotations ?? defaultAnnotations()
    assertObjectMembers(blocks, 'f.richText blocks')
    assertObjectMembers(annotations, 'f.richText annotations')
    for (const tag of Object.keys(annotations))
      if (tag in blocks) invalid(`f.richText: "${tag}" is used for both a block and an annotation.`)
    const extra: Partial<FieldDef> = { blocks, annotations }
    if (options?.styles) extra.styles = [...options.styles]
    if (options?.lists) extra.lists = [...options.lists]
    if (options?.decorators) extra.decorators = [...options.decorators]
    return new Field(base('richText', options, extra))
  },
}

/**
 * Name a composition of core fields as a plugin field type, for example
 * `defineFieldType('seo.group', f.object({ ... }))`. The inferred type is the
 * underlying field's, so every store and surface handles it unchanged.
 */
export function defineFieldType<F extends AnyField>(typeName: string, field: F): F {
  if (!/^[a-zA-Z][a-zA-Z0-9]*\.[a-zA-Z][a-zA-Z0-9.]*$/.test(typeName))
    invalid(`defineFieldType: "${typeName}" must start with the plugin's prefix, for example "seo.group".`)
  return new Field({ ...field.def, typeName }) as F
}
