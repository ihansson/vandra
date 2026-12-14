/**
 * Turning stored documents into result rows (spec section 05, "Selection"):
 * applying `select`, collapsing localised fields, resolving assets, expanding
 * references and running reverse lookups. It mirrors `QueryRow` in
 * `query/typed.ts` and assumes the selection has passed `checkQuery`.
 */

import { type AssetUrlResolver, assetKeyOf } from '../asset-urls.js'
import { ASSET_TYPE, ASSET_USE_RESERVED, type StoredDocument } from '../document.js'
import { VandraError } from '../errors.js'
import {
  isReferencedBySelection,
  REFERENCED_BY_DEFAULT_LIMIT,
  type ReferencedByForm,
  type SelectForm,
} from '../query/form.js'
import type { AnyField, FieldDef } from '../schema/fields.js'
import type { AnySchema } from '../schema/schema.js'
import type { AnyTypeDef } from '../schema/type.js'
import type { AssetStore } from '../store.js'
import { planReferencedBy, type ReferencedByPlan } from './check.js'
import { collapse, type LocaleContext, localeOfDoc, pickVersion } from './locale.js'
import { getOne, type Source } from './source.js'
import {
  DOC_SYSTEM_FIELDS,
  isObj,
  LOCALE_SYSTEM_FIELDS,
  type Obj,
  own,
  SYSTEM_FIELDS,
  typeOf,
} from './util.js'
import type { CompiledWhere } from './where.js'

/** The top-level fields a selection reads, or undefined when it reads the whole document. */
export function fieldsOf(select: SelectForm | true | undefined): string[] | undefined {
  return select === undefined || select === true || select['*'] === true ? undefined : Object.keys(select)
}

type Select = SelectForm | true

export interface ShaperOptions {
  schema: AnySchema
  source: Source
  locale: LocaleContext | undefined
  raw: boolean
  /** Return rich text fields as Markdown. */
  markdown?: boolean
  assets: AssetStore | undefined
  /** Where an asset's file is fetched from. Defaults to the asset store's `url`. */
  assetUrl?: AssetUrlResolver
  /** Keep the documents the caller may read. */
  readable(docs: StoredDocument[]): Promise<StoredDocument[]>
  /** Keep the documents a compiled filter matches. */
  matching(docs: StoredDocument[], where: CompiledWhere): Promise<StoredDocument[]>
}

function put(out: Obj, key: string, value: unknown): void {
  if (value !== undefined) out[key] = value
}

async function mapDefined<T>(items: readonly T[], fn: (item: T) => Promise<unknown>): Promise<unknown[]> {
  const out = await Promise.all(items.map(fn))
  return out.filter((item) => item !== undefined)
}

export class Shaper {
  readonly #o: ShaperOptions
  readonly #urls = new Map<string, Promise<string>>()
  readonly #reverse = new WeakMap<ReferencedByForm, ReferencedByPlan>()

  constructor(options: ShaperOptions) {
    this.#o = options
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  /** One row. `select` undefined or true means the whole document. */
  async doc(doc: StoredDocument, select: Select | undefined): Promise<Obj> {
    const type = typeOf(this.#o.schema, doc._type)
    const fields: Record<string, AnyField> = type?.fields ?? {}
    if (select === undefined || select === true) return this.#wholeDoc(doc, type, fields)
    const out: Obj = select['*'] === true ? await this.#wholeDoc(doc, type, fields) : {}
    await Promise.all(
      Object.entries(select).map(async ([key, sel]) => {
        if (key === '*') return
        const field = own(fields, key)
        if (field) {
          const value = await this.#value(field.def, doc[key], sel as Select)
          if (value === undefined) delete out[key]
          else out[key] = value
        } else if (Object.hasOwn(SYSTEM_FIELDS, key)) put(out, key, doc[key])
        else if (isReferencedBySelection(sel)) out[key] = await this.#referencedBy(doc, sel.$referencedBy)
      }),
    )
    // Rows come back in the order the selection was written.
    const ordered: Obj = {}
    for (const key of Object.keys(select)) if (key !== '*' && key in out) ordered[key] = out[key]
    return select['*'] === true ? { ...out, ...ordered } : ordered
  }

  async #wholeDoc(
    doc: StoredDocument,
    type: AnyTypeDef | undefined,
    fields: Record<string, AnyField>,
  ): Promise<Obj> {
    const out: Obj = {}
    for (const key of DOC_SYSTEM_FIELDS) put(out, key, doc[key])
    if (type?.localized) for (const key of LOCALE_SYSTEM_FIELDS) put(out, key, doc[key])
    return Object.assign(out, await this.#fields(fields, doc, true))
  }

  // -------------------------------------------------------------------------
  // Fields
  // -------------------------------------------------------------------------

  /** The fields of an object. Fields the schema does not know are left out. */
  async #fields(fields: Record<string, AnyField>, container: Obj, select: Select): Promise<Obj> {
    const all = select === true || select['*'] === true
    const names = all ? Object.keys(fields) : Object.keys(select).filter((key) => own(fields, key))
    const values = await Promise.all(
      names.map((name) => {
        const sel = select === true ? true : ((select[name] as Select | undefined) ?? true)
        return this.#value(fields[name]!.def, container[name], sel)
      }),
    )
    const out: Obj = {}
    for (const [index, name] of names.entries()) put(out, name, values[index])
    return out
  }

  /** One field's value, with localisation applied. */
  async #value(def: Readonly<FieldDef>, stored: unknown, select: Select): Promise<unknown> {
    if (stored === undefined) return undefined
    if (!def.localized) return this.#base(def, stored, select)
    const locale = this.#o.locale
    if (locale) {
      const value = collapse(stored, locale)
      return value === undefined ? undefined : this.#base(def, value, select)
    }
    if (!isObj(stored)) return undefined
    const out: Obj = {}
    for (const code of this.#o.schema.locales as readonly string[])
      if (stored[code] !== undefined) put(out, code, await this.#base(def, stored[code], select))
    return out
  }

  async #base(def: Readonly<FieldDef>, stored: unknown, select: Select): Promise<unknown> {
    switch (def.kind) {
      case 'object':
        return isObj(stored) ? this.#fields(def.fields ?? {}, stored, select) : undefined
      case 'array':
        return Array.isArray(stored) && def.of
          ? mapDefined(stored, (item) => this.#item(def.of!.def, item, select))
          : undefined
      case 'union':
        return this.#member(def.members ?? {}, stored, select)
      case 'reference':
        return select === true ? this.#ref(stored) : this.#expand(def, stored, select)
      case 'asset':
        return this.#asset(def, stored)
      case 'richText':
        if (!Array.isArray(stored)) return undefined
        if (this.#o.markdown) {
          // Loaded on first use, so a query that never asks for Markdown never loads the converter.
          const { toMarkdown } = await import('../rich-text/markdown.js')
          return toMarkdown(def, stored)
        }
        return mapDefined(stored, (block) => this.#block(def, block, select))
      default:
        return stored
    }
  }

  /** An item of a list. Objects in lists keep their `_key`. */
  async #item(def: Readonly<FieldDef>, stored: unknown, select: Select): Promise<unknown> {
    const value = await this.#base(def, stored, select)
    // A reference in a list that resolves to nothing is dropped, so lists hold no nulls.
    if (value === null) return undefined
    if (!isObj(value) || !isObj(stored) || typeof stored._key !== 'string') return value
    if (def.kind === 'reference' && select !== true) return value
    return { _key: stored._key, ...value }
  }

  /**
   * A union member, a custom block or an annotation. A tag that is selected
   * takes its own selection, `'*'` covers the rest, and anything else is left
   * out. A tag the schema no longer knows is returned as stored.
   */
  async #member(members: Record<string, AnyField>, stored: unknown, select: Select): Promise<unknown> {
    if (!isObj(stored) || typeof stored._type !== 'string') return undefined
    const tag = stored._type
    const own_ = select === true ? undefined : (select[tag] as Select | undefined)
    if (select !== true && own_ === undefined && select['*'] !== true) return undefined
    const member = own(members, tag)
    if (!member) return stored
    const out: Obj = {}
    put(out, '_key', stored._key)
    out._type = tag
    return Object.assign(out, await this.#fields(member.def.fields ?? {}, stored, own_ ?? true))
  }

  /** A block of rich text. Text blocks come back whole, with their annotations shaped. */
  async #block(def: Readonly<FieldDef>, stored: unknown, select: Select): Promise<unknown> {
    if (!isObj(stored)) return undefined
    if (stored._type !== 'block') return this.#member(def.blocks ?? {}, stored, select)
    if (!Array.isArray(stored.markDefs)) return stored
    const markDefs = await mapDefined(stored.markDefs, (mark) =>
      this.#member(def.annotations ?? {}, mark, select),
    )
    return { ...stored, markDefs }
  }

  #ref(stored: unknown): unknown {
    return isObj(stored) && typeof stored._ref === 'string' ? { _ref: stored._ref } : undefined
  }

  // -------------------------------------------------------------------------
  // References
  // -------------------------------------------------------------------------

  /**
   * The document a reference resolves to, or null. With a locale, a reference
   * to a document-localised type resolves to that locale's version, then along
   * the fallback chain, then to the document it points at. With fallback off
   * it is the requested locale or null.
   */
  async target(id: string): Promise<StoredDocument | null> {
    const { schema, source, locale } = this.#o
    let doc = await getOne(source, id)
    if (!doc) return null
    if (locale && typeOf(schema, doc._type)?.localized && localeOfDoc(schema, doc) !== locale.code) {
      const versions = await this.#o.readable(await source.versions(doc))
      const version = pickVersion(schema, versions, locale.chain)
      if (version) doc = version
      else if (locale.strict) return null
    }
    return (await this.#o.readable([doc]))[0] ?? null
  }

  async #expand(def: Readonly<FieldDef>, stored: unknown, select: SelectForm): Promise<unknown> {
    if (!isObj(stored) || typeof stored._ref !== 'string') return undefined
    const target = await this.target(stored._ref)
    const to = def.to ?? []
    if (!target || !to.includes(target._type)) return null
    if (to.length === 1) return this.#whole(target, select)
    // A reference to several types is selected by type name, like a union.
    const own_ = select[target._type] as Select | undefined
    if (own_ === undefined && select['*'] !== true) return null
    if (own_ === undefined || own_ === true) return this.#whole(target, true)
    return { _type: target._type, ...(await this.#whole(target, own_)) }
  }

  /** A row for a document the source may hold without its large values. */
  async #whole(doc: StoredDocument, select: Select | undefined): Promise<Obj> {
    const [whole] = await this.#o.source.full([doc], fieldsOf(select))
    return this.doc(whole ?? doc, select)
  }

  async #referencedBy(doc: StoredDocument, form: ReferencedByForm): Promise<unknown> {
    const { schema, source, locale } = this.#o
    let plan = this.#reverse.get(form)
    if (!plan) {
      plan = planReferencedBy(schema, locale, form)
      this.#reverse.set(form, plan)
    }
    const type = typeOf(schema, form.type)!
    const def = (type.fields as Record<string, AnyField>)[form.field]!.def
    let docs = await this.#o.readable(await source.referrers(doc._id, form.type, form.field, def))
    if (locale && type.localized) docs = docs.filter((other) => localeOfDoc(schema, other) === locale.code)
    if (plan.where) docs = await this.#o.matching(docs, plan.where)
    if (form.count) return docs.length
    docs = [...docs].sort(plan.order.compare).slice(0, form.limit ?? REFERENCED_BY_DEFAULT_LIMIT)
    docs = await source.full(docs, fieldsOf(form.select))
    return Promise.all(docs.map((other) => this.doc(other, form.select)))
  }

  // -------------------------------------------------------------------------
  // Assets
  // -------------------------------------------------------------------------

  #url(asset: StoredDocument): Promise<string> {
    const store = this.#o.assets
    if (!store)
      throw new VandraError(
        'unsupported',
        'This query returns an asset, and no asset store is configured to give it a URL. Add one, or use raw.',
      )
    // A draft copy of an asset is one that was never published.
    const published = !this.#o.source.isDraft(asset._id)
    const key = assetKeyOf(asset)
    const cacheKey = `${published ? 'p' : 'd'}:${asset._id}:${key}`
    let url = this.#urls.get(cacheKey)
    if (!url) {
      url = this.#o.assetUrl ? this.#o.assetUrl(asset, published) : store.url(key)
      this.#urls.set(cacheKey, url)
    }
    return url
  }

  /**
   * An asset field: the reference, this use's fields and, unless the query is
   * raw, the URL and details from the asset document. An asset that is missing
   * or not readable leaves the field out.
   */
  async #asset(def: Readonly<FieldDef>, stored: unknown): Promise<unknown> {
    if (!isObj(stored) || typeof stored._ref !== 'string') return undefined
    const out: Obj = { _ref: stored._ref }
    const use = await this.#fields(def.fields ?? {}, stored, true)
    if (this.#o.raw) {
      for (const key of ASSET_USE_RESERVED) put(out, key, stored[key])
      return Object.assign(out, use)
    }
    const found = await getOne(this.#o.source, stored._ref)
    const readable = found?._type === ASSET_TYPE ? (await this.#o.readable([found]))[0] : undefined
    if (!readable) return undefined
    const asset = (await this.#o.source.full([readable]))[0] ?? readable
    out.url = await this.#url(asset)
    for (const key of ['mimeType', 'width', 'height', 'lqip']) put(out, key, asset[key])
    Object.assign(out, await this.#fields(this.#o.schema.assetFields, asset, true))
    put(out, 'alt', stored.alt ?? asset.alt)
    put(out, 'crop', stored.crop)
    put(out, 'hotspot', stored.hotspot)
    return Object.assign(out, use)
  }
}
