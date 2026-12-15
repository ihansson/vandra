/**
 * The Translations screen on the rail: every translated document and the
 * state of each language, filtered to what still needs work. Its address
 * holds the filter and the language, `#/tool/translations/<filter>/<locale>`,
 * so a link to "everything missing in German" can be shared.
 */
import type { TypeManifest } from '@vandra/core'
import { Banner, DataTable, EmptyState, Inline, Select } from '@vandra/ui'
import {
  countStates,
  documentRows,
  fieldRows,
  filterRows,
  localization,
  localizedFields,
  type OverviewFilter,
  type OverviewRow,
  sourceLocale,
  titleField,
  translatedTypes,
} from '../status.js'
import { localeName, StateBadge, Styles, typeLabel, useLoad } from './parts.js'
import type { TranslationsToolProps } from './props.js'

const PAGE = 200
/** At most this many documents per type are read, so a large project still opens the screen quickly. */
const MAX_PAGES = 25

const FILTERS: Array<{ value: OverviewFilter; label: string }> = [
  { value: 'todo', label: 'Needs work' },
  { value: 'missing', label: 'Missing' },
  { value: 'stale', label: 'Out of date' },
  { value: 'all', label: 'Everything' },
]

export function parseRoute(route: string): { filter: OverviewFilter; locale?: string } {
  const [first, second] = route.split('/').filter(Boolean)
  const filter = FILTERS.some((entry) => entry.value === first) ? (first as OverviewFilter) : 'todo'
  return { filter, ...(second ? { locale: second } : {}) }
}

type Doc = Record<string, unknown>

async function readType(
  props: TranslationsToolProps,
  type: TypeManifest,
): Promise<{ rows: OverviewRow[]; truncated: boolean }> {
  const kind = localization(type)
  const title = titleField(type)
  const select: Record<string, true> = { _id: true, _updatedAt: true }
  if (title) select[title] = true
  if (kind === 'document') Object.assign(select, { _locale: true, _translationKey: true })
  else for (const name of localizedFields(type)) select[name] = true
  const docs: Doc[] = []
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await props.api['documents.query']({
      from: type.name,
      perspective: props.capabilities.drafts ? 'draft' : 'published',
      select,
      orderBy: [{ field: '_id', direction: 'asc' }],
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    } as never)
    docs.push(...(page.items as Doc[]))
    cursor = page.cursor
    pages += 1
  } while (cursor && pages < MAX_PAGES)
  const rows =
    kind === 'document' ? documentRows(props.manifest, type, docs) : fieldRows(props.manifest, type, docs)
  return { rows, truncated: Boolean(cursor) }
}

export function TranslationsTool(props: TranslationsToolProps) {
  const { manifest, navigate, navigateTool } = props
  const { filter, locale: routeLocale } = parseRoute(props.route)
  const source = sourceLocale(manifest)
  const targets = manifest.locales.filter((code) => code !== source)
  const locale = routeLocale && targets.includes(routeLocale) ? routeLocale : undefined
  const types = translatedTypes(manifest)
  const loaded = useLoad(
    () => Promise.all(types.map(async (type) => ({ type, ...(await readType(props, type)) }))),
    [types.map((type) => type.name).join(',')],
  )
  const go = (next: { filter?: OverviewFilter; locale?: string | undefined }) => {
    const f = next.filter ?? filter
    const l = 'locale' in next ? next.locale : locale
    navigateTool(l ? `${f}/${l}` : f === 'todo' ? '' : f)
  }

  if (types.length === 0)
    return (
      <div className="vi18n">
        <Styles />
        <EmptyState title="Nothing to translate">
          {manifest.locales.length < 2
            ? 'The schema has one locale. Add more under locales in the schema to translate content.'
            : 'No type is localised, and no type has localised fields.'}
        </EmptyState>
      </div>
    )

  const all = loaded.data?.flatMap((entry) => entry.rows) ?? []
  const counts = countStates(all)
  const shownLocales = locale
    ? manifest.locales.filter((code) => code === source || code === locale)
    : manifest.locales

  return (
    <div className="vi18n" data-testid="translations-tool">
      <Styles />
      <h1>Translations</h1>
      <Inline gap={2} wrap>
        <Select
          className="vi18n-pick"
          aria-label="Show"
          value={filter}
          onChange={(value) => value && go({ filter: value as OverviewFilter })}
          options={FILTERS}
        />
        <Select
          className="vi18n-pick"
          aria-label="Language"
          value={locale ?? 'any'}
          onChange={(value) => go({ locale: !value || value === 'any' ? undefined : value })}
          options={[
            { value: 'any', label: 'Every language' },
            ...targets.map((code) => ({ value: code, label: `${localeName(code)} (${code})` })),
          ]}
        />
      </Inline>
      {loaded.data ? (
        <div className="vi18n-summary" data-testid="translations-summary">
          {(locale ? [locale] : targets).map((code) => {
            const count = counts[code]
            if (!count) return null
            const parts = [
              count.missing ? `${count.missing} missing` : '',
              count.stale ? `${count.stale} out of date` : '',
              count.partial ? `${count.partial} incomplete` : '',
            ].filter(Boolean)
            return (
              <span key={code}>
                <strong>{localeName(code)}</strong>: {parts.length ? parts.join(', ') : 'all up to date'}
              </span>
            )
          })}
        </div>
      ) : null}
      {loaded.error ? (
        <Banner tone="danger" title="Translations could not be read">
          {loaded.error.message}
        </Banner>
      ) : null}
      {!loaded.data ? (
        <p className="vi18n-muted" aria-busy="true">
          Reading documents…
        </p>
      ) : (
        loaded.data.map(({ type, rows, truncated }) => {
          const shown = filterRows(rows, filter, locale)
          return (
            <section key={type.name} aria-labelledby={`vi18n-type-${type.name}`}>
              <Inline gap={2}>
                <h2 id={`vi18n-type-${type.name}`}>{typeLabel(type)}</h2>
                <span className="vi18n-muted">
                  {localization(type) === 'document' ? 'a document per language' : 'localised fields'}
                </span>
              </Inline>
              {truncated ? (
                <p className="vi18n-muted">Only the first {PAGE * MAX_PAGES} documents are shown.</p>
              ) : null}
              {shown.length === 0 ? (
                <p className="vi18n-muted">
                  {rows.length === 0 ? 'No documents yet.' : 'Nothing to do here.'}
                </p>
              ) : (
                <DataTable
                  rows={shown}
                  rowKey={(row) => row.id}
                  columns={[
                    {
                      key: 'title',
                      header: 'Document',
                      rowHeader: true,
                      cell: (row) => (
                        <button
                          type="button"
                          className="vi18n-title-button"
                          onClick={() => navigate(`/doc/${row.id}/view/translations`)}
                        >
                          {row.title}
                        </button>
                      ),
                    },
                    ...shownLocales.map((code) => ({
                      key: code,
                      header: <span className="vi18n-locale">{code}</span>,
                      cell: (row: OverviewRow) => {
                        const status = row.locales.find((entry) => entry.locale === code)
                        return status ? <StateBadge status={status} /> : null
                      },
                    })),
                  ]}
                />
              )}
            </section>
          )
        })
      )}
    </div>
  )
}
