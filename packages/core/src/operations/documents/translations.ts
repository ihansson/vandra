/**
 * Translation status (M3, for `@vandracms/i18n`): which languages a document
 * has, which are missing, and which are older than the source.
 */
import type { StoredDocument } from '../../document.js'
import type { AnyField } from '../../schema/fields.js'
import { READ_DOCUMENTS } from '../access.js'
import { defineOperation } from '../define.js'
import { s } from '../input.js'
import { expectedTypeInput, idInput } from './schemas.js'
import { assertType, loadCopies, notFound, readableIds, typeDef } from './shared.js'

/** One locale of a document, as `documents.translations` reports it. */
export interface TranslationStatus {
  locale: string
  /** Whether this language exists: a version of its own, or a value in every localised field. */
  exists: boolean
  /** Per-document localisation: the id of this language's version. */
  id?: string
  /** Per-document localisation in the draft perspective: whether the version has unpublished changes. */
  status?: 'draft' | 'published'
  /** Per-document localisation: when the version was last changed. */
  updatedAt?: string
  /**
   * Per-document localisation: the source (the default locale's version)
   * changed after this version did. Never set on the source itself.
   */
  stale?: boolean
  /** Per-field localisation: the top-level localised fields with no value in this locale. */
  missingFields?: string[]
}

export interface TranslationsResult {
  id: string
  type: string
  /** `document` for a type localised per document, `field` for localised fields, `none` otherwise. */
  localization: 'document' | 'field' | 'none'
  /** The locale translations are made from: the schema's default locale. */
  sourceLocale?: string
  /** Per-document localisation: the key the versions share. */
  translationKey?: string
  /** Every locale of the schema, in the schema's order. */
  locales: TranslationStatus[]
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

export const translations = defineOperation({
  name: 'documents.translations',
  description:
    "A document's translation status for every locale of the schema. For a type localised per document: each language version's id, whether it has unpublished changes, when it last changed, and whether it is stale (the default locale's version changed after it). For localised fields: the fields still empty in each locale. Missing languages are listed with exists: false.",
  input: s.object({
    id: idInput().describe('Any language version of the document.'),
    type: expectedTypeInput(),
    perspective: s
      .enum(['published', 'draft'])
      .optional()
      .describe(
        'Defaults to draft, which shows unpublished versions and changes and needs the permission to read drafts.',
      ),
  }),
  output: s.custom<TranslationsResult>({
    jsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        type: { type: 'string' },
        localization: { type: 'string', enum: ['document', 'field', 'none'] },
        sourceLocale: { type: 'string' },
        translationKey: { type: 'string' },
        locales: { type: 'array', items: { type: 'object' } },
      },
      required: ['id', 'type', 'localization', 'locales'],
    },
  }),
  permission: READ_DOCUMENTS,
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => (input.perspective ?? 'draft') === 'draft',
  async run(ctx, input) {
    const perspective = input.perspective ?? 'draft'
    const [copies] = await loadCopies(ctx, [input.id])
    const doc = perspective === 'draft' ? copies?.current : copies?.published
    if (!doc || !(await readableIds(ctx, [doc], perspective)).has(doc._id)) throw notFound(input.id)
    assertType(doc, input.type)
    const type = typeDef(ctx, doc._type)
    const locales = [...ctx.schema.locales] as string[]
    const sourceLocale = ctx.schema.defaultLocale as string | undefined
    const base = { id: doc._id, type: type.name, ...(sourceLocale ? { sourceLocale } : {}) }

    if (type.localized) {
      const key = doc._translationKey ?? doc._id
      // Through the engine, so the read rule hides the versions the caller may not see.
      const found = await ctx.engine.execute(
        {
          from: type.name,
          where: { _translationKey: { eq: key } } as never,
          select: { _id: true, _locale: true, _updatedAt: true },
          perspective,
          limit: Math.max(locales.length * 4, 100),
        },
        ctx.reading,
      )
      const rows = found.items as Array<
        Pick<StoredDocument, '_id' | '_locale' | '_updatedAt'> & { _status?: 'draft' | 'published' }
      >
      const byLocale = new Map<string, (typeof rows)[number]>()
      for (const row of rows) if (row._locale && !byLocale.has(row._locale)) byLocale.set(row._locale, row)
      const source = sourceLocale ? byLocale.get(sourceLocale) : undefined
      return {
        ...base,
        localization: 'document' as const,
        translationKey: key,
        locales: locales.map((locale): TranslationStatus => {
          const row = byLocale.get(locale)
          if (!row) return { locale, exists: false }
          return {
            locale,
            exists: true,
            id: row._id,
            ...(perspective === 'draft' && row._status ? { status: row._status } : {}),
            updatedAt: row._updatedAt,
            ...(locale !== sourceLocale && source ? { stale: source._updatedAt > row._updatedAt } : {}),
          }
        }),
      }
    }

    const localizedFields = Object.entries(type.fields as Record<string, AnyField>)
      .filter(([, field]) => field.def.localized)
      .map(([name]) => name)
    if (localizedFields.length === 0) return { ...base, localization: 'none' as const, locales: [] }
    return {
      ...base,
      localization: 'field' as const,
      locales: locales.map((locale): TranslationStatus => {
        const missingFields = localizedFields.filter((name) => {
          const value = doc[name]
          return !(
            typeof value === 'object' &&
            value !== null &&
            hasValue((value as Record<string, unknown>)[locale])
          )
        })
        return { locale, exists: missingFields.length < localizedFields.length, missingFields }
      }),
    }
  },
})
