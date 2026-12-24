/**
 * The Translations screen on the rail: every translated document and the
 * state of each language, filtered to what still needs work. Its address
 * holds the filter and the language, `#/tool/translations/<filter>/<locale>`,
 * so a link to "everything missing in German" can be shared.
 */
import type { TypeManifest } from '@vandracms/core'
import { Banner, DataTable, EmptyState, Inline, Select } from '@vandracms/ui'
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
import { useI18nStrings } from './strings.js'

const PAGE = 200
/** At most this many documents per type are read, so a large project still opens the screen quickly. */
const MAX_PAGES = 25

const FILTERS: readonly OverviewFilter[] = ['todo', 'missing', 'stale', 'all']

export function parseRoute(route: string): { filter: OverviewFilter; locale?: string } {
  const [first, second] = route.split('/').filter(Boolean)
  const filter = FILTERS.includes(first as OverviewFilter) ? (first as OverviewFilter) : 'todo'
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
  const { say, strings } = useI18nStrings()
  const language = (code: string) => localeName(code, strings.locale)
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
        <EmptyState title={say('i18n.nothing')}>
          {manifest.locales.length < 2 ? say('i18n.nothing.oneLocale') : say('i18n.nothing.noTypes')}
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
      <h1>{say('i18n.title')}</h1>
      <Inline gap={2} wrap>
        <Select
          className="vi18n-pick"
          aria-label={say('i18n.filter')}
          value={filter}
          onChange={(value) => value && go({ filter: value as OverviewFilter })}
          options={FILTERS.map((value) => ({ value, label: say(`i18n.filter.${value}`) }))}
        />
        <Select
          className="vi18n-pick"
          aria-label={say('i18n.language')}
          value={locale ?? 'any'}
          onChange={(value) => go({ locale: !value || value === 'any' ? undefined : value })}
          options={[
            { value: 'any', label: say('i18n.anyLanguage') },
            ...targets.map((code) => ({
              value: code,
              label: say('i18n.localeOption', { language: language(code), code }),
            })),
          ]}
        />
      </Inline>
      {loaded.data ? (
        <div className="vi18n-summary" data-testid="translations-summary">
          {(locale ? [locale] : targets).map((code) => {
            const count = counts[code]
            if (!count) return null
            const parts = [
              count.missing ? say('i18n.count.missing', { count: count.missing }) : '',
              count.stale ? say('i18n.count.stale', { count: count.stale }) : '',
              count.partial ? say('i18n.count.partial', { count: count.partial }) : '',
            ].filter(Boolean)
            return (
              <span key={code}>
                {strings.rich('i18n.summary', {
                  language: <strong>{language(code)}</strong>,
                  counts: parts.length ? strings.list(parts, 'unit') : say('i18n.count.allDone'),
                })}
              </span>
            )
          })}
        </div>
      ) : null}
      {loaded.error ? (
        <Banner tone="danger" title={say('i18n.readFailed')}>
          {loaded.error.message}
        </Banner>
      ) : null}
      {!loaded.data ? (
        <p className="vi18n-muted" aria-busy="true">
          {say('i18n.readingDocuments')}
        </p>
      ) : (
        loaded.data.map(({ type, rows, truncated }) => {
          const shown = filterRows(rows, filter, locale)
          return (
            <section key={type.name} aria-labelledby={`vi18n-type-${type.name}`}>
              <Inline gap={2}>
                <h2 id={`vi18n-type-${type.name}`}>{typeLabel(type)}</h2>
                <span className="vi18n-muted">
                  {localization(type) === 'document' ? say('i18n.kind.document') : say('i18n.kind.field')}
                </span>
              </Inline>
              {truncated ? (
                <p className="vi18n-muted">{say('i18n.truncated', { count: PAGE * MAX_PAGES })}</p>
              ) : null}
              {shown.length === 0 ? (
                <p className="vi18n-muted">
                  {rows.length === 0 ? say('i18n.noDocuments') : say('i18n.nothingToDo')}
                </p>
              ) : (
                <DataTable
                  rows={shown}
                  rowKey={(row) => row.id}
                  columns={[
                    {
                      key: 'title',
                      header: say('i18n.column.document'),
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
