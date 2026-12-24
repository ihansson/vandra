/**
 * Translation status without React: which types are translated and how,
 * what each language of a document is missing, and the rows of the
 * missing translations screen. The Studio half draws these; tests and
 * scripts can use them on their own.
 */
import type { FieldManifest, SchemaManifest, TranslationsResult, TypeManifest } from '@vandracms/core'

type Doc = Record<string, unknown>

/** `document` for one document per locale, `field` for localised fields, `none` when a type is not translated. */
export type Localization = 'document' | 'field' | 'none'

/**
 * One locale of a document:
 *
 * - `source`: the default locale, which translations are made from.
 * - `done`: translated, and not older than the source.
 * - `stale`: a version of its own that is older than the source's last change.
 * - `partial`: localised fields, some of them still empty in this locale.
 * - `missing`: nothing in this locale yet.
 */
export type LocaleState = 'source' | 'done' | 'stale' | 'partial' | 'missing'

export interface LocaleStatus {
  locale: string
  state: LocaleState
  /** Per-document localisation: the id of this language's version. */
  id?: string
  /** The version has unpublished changes. */
  draft?: boolean
  updatedAt?: string
  /** Localised fields: the ones still empty in this locale. */
  missingFields?: string[]
}

export const STATE_LABEL: Record<LocaleState, string> = {
  source: 'Source',
  done: 'Up to date',
  stale: 'Out of date',
  partial: 'Incomplete',
  missing: 'Missing',
}

/** How a type is translated. */
export function localization(type: TypeManifest): Localization {
  if (type.localized) return 'document'
  return localizedFields(type).length ? 'field' : 'none'
}

/** The top-level fields localised per field, in schema order. */
export function localizedFields(type: TypeManifest): string[] {
  return Object.entries(type.fields)
    .filter(([, field]) => field.localized)
    .map(([name]) => name)
}

/** The types with something to translate, when the schema has more than one locale. */
export function translatedTypes(manifest: SchemaManifest): TypeManifest[] {
  if (manifest.locales.length < 2) return []
  return manifest.types.filter((type) => localization(type) !== 'none')
}

/** The locale translations are made from: the default, else the first. */
export function sourceLocale(manifest: SchemaManifest): string | undefined {
  return manifest.defaultLocale ?? manifest.locales[0]
}

/** The field the Studio names a document by: the same rule as the Studio's own. */
export function titleField(type: TypeManifest): string | undefined {
  const hint = type.studio?.title
  if (typeof hint === 'string' && type.fields[hint]) return hint
  for (const name of ['title', 'name', 'label', 'heading', 'filename'])
    if (type.fields[name]?.kind === 'string') return name
  return Object.entries(type.fields).find(([, field]) => field.kind === 'string')?.[0]
}

/** Whether a stored value counts as filled in: the same rule as `documents.translations`. */
export function hasValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

/** A document's title in one locale. A localised title falls back to the source locale. */
export function documentTitle(type: TypeManifest, doc: Doc | undefined, locale?: string): string {
  const name = titleField(type)
  const value = name ? doc?.[name] : undefined
  if (typeof value === 'string' && value) return value
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const map = value as Record<string, unknown>
    const text =
      (locale ? map[locale] : undefined) ?? Object.values(map).find((v) => typeof v === 'string' && v)
    if (typeof text === 'string' && text) return text
  }
  return 'Untitled'
}

/** How the side-by-side view edits a field: one line, several, or not at all (open the editor). */
export function textInput(field: FieldManifest): 'line' | 'multiline' | null {
  if (field.kind !== 'string' || field.typeName) return null
  return field.studio?.multiline ? 'multiline' : 'line'
}

/** The fields the side-by-side view lists: every field for a type translated per document, else the localised ones. */
export function comparedFields(type: TypeManifest): string[] {
  return localization(type) === 'document' ? Object.keys(type.fields) : localizedFields(type)
}

/** `documents.translations` as one status per locale. */
export function statusFromResult(result: TranslationsResult): LocaleStatus[] {
  return result.locales.map((entry) => {
    const base = { locale: entry.locale }
    if (result.localization === 'document') {
      if (!entry.exists) return { ...base, state: 'missing' }
      return {
        ...base,
        state: entry.locale === result.sourceLocale ? 'source' : entry.stale ? 'stale' : 'done',
        ...(entry.id ? { id: entry.id } : {}),
        ...(entry.status === 'draft' ? { draft: true } : {}),
        ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      }
    }
    const missingFields = entry.missingFields ?? []
    return {
      ...base,
      state: fieldState(entry.locale === result.sourceLocale, entry.exists, missingFields.length),
      missingFields,
    }
  })
}

function fieldState(isSource: boolean, exists: boolean, missing: number): LocaleState {
  if (isSource) return 'source'
  if (!exists) return 'missing'
  return missing ? 'partial' : 'done'
}

/** One row of the missing translations screen: a document and every locale's state. */
export interface OverviewRow {
  /** The document to open: the source version when there is one. */
  id: string
  type: string
  title: string
  locales: LocaleStatus[]
}

/**
 * Rows for a type translated per document, from its documents in any
 * locale with `_id`, `_locale`, `_translationKey`, `_updatedAt`, `_status`
 * and the title field. Versions are grouped by their translation key.
 */
export function documentRows(
  manifest: SchemaManifest,
  type: TypeManifest,
  docs: readonly Doc[],
): OverviewRow[] {
  const source = sourceLocale(manifest)
  const groups = new Map<string, Map<string, Doc>>()
  for (const doc of docs) {
    const key = String(doc._translationKey ?? doc._id)
    const locale = typeof doc._locale === 'string' ? doc._locale : source
    if (!locale) continue
    const group = groups.get(key) ?? new Map<string, Doc>()
    if (!group.has(locale)) group.set(locale, doc)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => {
    const sourceDoc = source ? group.get(source) : undefined
    const first = sourceDoc ?? [...group.values()][0]!
    return {
      id: String(first._id),
      type: type.name,
      title: documentTitle(type, first),
      locales: manifest.locales.map((locale): LocaleStatus => {
        const doc = group.get(locale)
        if (!doc) return { locale, state: 'missing' }
        const updatedAt = typeof doc._updatedAt === 'string' ? doc._updatedAt : undefined
        const sourceUpdated = typeof sourceDoc?._updatedAt === 'string' ? sourceDoc._updatedAt : undefined
        const state: LocaleState =
          locale === source
            ? 'source'
            : sourceUpdated && updatedAt && sourceUpdated > updatedAt
              ? 'stale'
              : 'done'
        return {
          locale,
          state,
          id: String(doc._id),
          ...(doc._status === 'draft' ? { draft: true } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        }
      }),
    }
  })
}

/** Rows for a type with localised fields, from its documents with those fields and the title field. */
export function fieldRows(manifest: SchemaManifest, type: TypeManifest, docs: readonly Doc[]): OverviewRow[] {
  const source = sourceLocale(manifest)
  const fields = localizedFields(type)
  return docs.map((doc) => ({
    id: String(doc._id),
    type: type.name,
    title: documentTitle(type, doc, source),
    locales: manifest.locales.map((locale): LocaleStatus => {
      const missingFields = fields.filter((name) => {
        const value = doc[name]
        return !(
          typeof value === 'object' &&
          value !== null &&
          hasValue((value as Record<string, unknown>)[locale])
        )
      })
      return {
        locale,
        state: fieldState(locale === source, missingFields.length < fields.length, missingFields.length),
        missingFields,
        ...(doc._status === 'draft' ? { draft: true } : {}),
      }
    }),
  }))
}

/** What the missing translations screen shows. */
export type OverviewFilter = 'todo' | 'missing' | 'stale' | 'all'

/** Whether one locale needs work under a filter. `todo` is anything not up to date. */
export function needsWork(status: LocaleStatus, filter: OverviewFilter): boolean {
  if (status.state === 'source') return false
  switch (filter) {
    case 'all':
      return true
    case 'missing':
      return status.state === 'missing'
    case 'stale':
      return status.state === 'stale'
    default:
      return status.state !== 'done'
  }
}

/** The rows with work to do in a locale, or in any locale when none is given. */
export function filterRows(
  rows: readonly OverviewRow[],
  filter: OverviewFilter,
  locale?: string,
): OverviewRow[] {
  if (filter === 'all') return [...rows]
  return rows.filter((row) =>
    row.locales.some((status) => (!locale || status.locale === locale) && needsWork(status, filter)),
  )
}

/** Counts per locale and state, for the screen's summary. */
export function countStates(rows: readonly OverviewRow[]): Record<string, Record<LocaleState, number>> {
  const counts: Record<string, Record<LocaleState, number>> = {}
  for (const row of rows)
    for (const status of row.locales) {
      const entry = counts[status.locale] ?? { source: 0, done: 0, stale: 0, partial: 0, missing: 0 }
      entry[status.state] += 1
      counts[status.locale] = entry
    }
  return counts
}
