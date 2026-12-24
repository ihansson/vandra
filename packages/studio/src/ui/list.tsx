/**
 * The middle pane: the documents of one type, with search, filters and
 * sort, which stay as they were left for each type while the tab is open.
 * The language versions of one document share a row, and a type with an
 * image field shows it in each row.
 */
import type { Query, SchemaManifest, TypeManifest } from '@vandracms/core'
import {
  Button,
  Field,
  IconButton,
  icons,
  ListRow,
  Menu,
  Pane,
  Popover,
  Select,
  Skeleton,
  StatusDot,
  type Strings,
  TextInput,
  useStrings,
} from '@vandracms/ui'
import { useEffect, useState } from 'react'
import { ASSET_TYPE, documentTitle, fieldLabel, humanize, typeLabel, typeValues } from '../model.js'
import { Slot, type StudioSlotProps } from '../slots.js'
import { englishStrings, translator } from '../strings/index.js'
import { relativeTime, useLoad, useStudio } from './context.js'
import { docRoute, newRoute } from './navigation.js'
import { StudioEmptyState } from './parts.js'
import { AssetThumb } from './pickers.js'

export type Row = Record<string, unknown> & { _id: string; _type: string }

const PAGE = 50
/** How long typing rests before the list searches. */
export const SEARCH_DELAY = 250
const SORTABLE = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])

/** How a row's state reads: a draft never published, published with changes, or published. */
export type RowState = 'draft' | 'changed' | 'published'

export function rowState(row: Row, published: ReadonlySet<string>): RowState {
  if (row._status !== 'draft') return 'published'
  return published.has(row._id) ? 'changed' : 'draft'
}

export { relativeTime } from './context.js'

/** The second line of a row: the subtitle hint, else the list columns, else when it changed. */
export function rowMeta(type: TypeManifest, row: Row, strings: Strings = englishStrings): string {
  const plain = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
  const subtitle = type.studio?.subtitle
  if (typeof subtitle === 'string' && plain(row[subtitle])) return plain(row[subtitle])
  const columns = (type.studio?.columns ?? []) as Array<string | { field: string }>
  const parts = columns
    .map((column) => (typeof column === 'string' ? column : column.field))
    .filter((name) => !name.startsWith('_') && !name.includes('.'))
    .map((name) => plain(row[name]))
    .filter(Boolean)
  if (parts.length) return parts.join(' · ')
  return relativeTime(row._updatedAt, Date.now(), strings)
}

/** How a list was left: kept per type for as long as the tab is open. */
export interface ListView {
  search: string
  sort: string
  direction: 'asc' | 'desc'
  filters: Record<string, string>
  live: boolean
}

const VIEW_KEY = 'vandra.studio.list.'

/** The list as it was last left for `type` in this tab, or nothing. A value that no longer fits the type is dropped. */
export function readListView(type: string): Partial<ListView> {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(VIEW_KEY + type) ?? 'null') as Record<
      string,
      unknown
    > | null
    if (typeof value !== 'object' || value === null) return {}
    const out: Partial<ListView> = {}
    if (typeof value.search === 'string') out.search = value.search
    if (typeof value.sort === 'string') out.sort = value.sort
    if (value.direction === 'asc' || value.direction === 'desc') out.direction = value.direction
    if (typeof value.live === 'boolean') out.live = value.live
    if (typeof value.filters === 'object' && value.filters !== null && !Array.isArray(value.filters))
      out.filters = Object.fromEntries(
        Object.entries(value.filters).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    return out
  } catch {
    return {}
  }
}

export function writeListView(type: string, view: ListView): void {
  try {
    window.sessionStorage.setItem(VIEW_KEY + type, JSON.stringify(view))
  } catch {
    // Storage is off: the list starts afresh next time.
  }
}

/** A value that settles `delay` ms after it last changed. An empty value settles at once. */
function useSettled(value: string, delay: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (value.trim() === '') {
      setSettled(value)
      return
    }
    const timer = window.setTimeout(() => setSettled(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return settled
}

/** A language's name in the Studio's language, such as "German" for `de`; the code when the browser cannot say. */
export function languageName(locale: string, uiLocale: string): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(locale) ?? locale
  } catch {
    return locale
  }
}

/** One row of a list: a document, with its other language versions for a type localised per document. */
export interface ListEntry {
  /** The version the row shows: the default language's, else the first listed. */
  document: Row
  /** Every version listed, in the schema's order of locales. One for a type not localised. */
  versions: Row[]
}

/**
 * The rows of a list. For a type localised per document, versions that
 * share a `_translationKey` become one row, placed where its first version
 * was listed.
 */
export function listEntries(rows: readonly Row[], manifest: SchemaManifest, type: TypeManifest): ListEntry[] {
  if (!type.localized) return rows.map((row) => ({ document: row, versions: [row] }))
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = typeof row._translationKey === 'string' ? row._translationKey : row._id
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  const order = (row: Row) => {
    const at = manifest.locales.indexOf(String(row._locale))
    return at < 0 ? manifest.locales.length : at
  }
  return [...groups.values()].map((group) => {
    const versions = [...group].sort((a, b) => order(a) - order(b))
    const source = versions.find((row) => row._locale === manifest.defaultLocale) ?? versions[0]!
    return { document: source, versions }
  })
}

/** The image field a type's rows show: its first top-level, not localised asset field that takes images. */
export function thumbnailField(type: TypeManifest): string | undefined {
  for (const [name, field] of Object.entries(type.fields))
    if (field.kind === 'asset' && !field.localized && (!field.accept || field.accept.startsWith('image')))
      return name
  return undefined
}

const refOf = (value: unknown): string | undefined => {
  const ref = (value as { _ref?: unknown } | null | undefined)?._ref
  return typeof ref === 'string' ? ref : undefined
}

export function DocumentListPane({ type, selected }: StudioSlotProps['DocumentList']) {
  const { api, manifest, capabilities, version, navigate } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const hint = type.studio?.orderBy
  const isAsset = type.name === ASSET_TYPE
  const [saved] = useState(() => readListView(type.name))

  const sortable = Object.entries(type.fields).filter(
    ([, field]) => SORTABLE.has(field.kind) && !field.localized,
  )
  const filterable = Object.entries(type.fields)
    .filter(([, field]) => (field.kind === 'enum' || field.kind === 'boolean') && !field.localized)
    .slice(0, 3)
  const sorts = ['_updatedAt', '_createdAt', ...sortable.map(([name]) => name)]
  const filterNames = new Set([...(type.localized ? ['_locale'] : []), ...filterable.map(([name]) => name)])

  const [search, setSearch] = useState(saved.search ?? '')
  const [sort, setSort] = useState(
    saved.sort && sorts.includes(saved.sort) ? saved.sort : (hint?.field ?? '_updatedAt'),
  )
  const [direction, setDirection] = useState<'asc' | 'desc'>(
    saved.direction ?? hint?.direction ?? (hint ? 'asc' : 'desc'),
  )
  const [limit, setLimit] = useState(PAGE)
  const [filters, setFilters] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(saved.filters ?? {}).filter(([name]) => filterNames.has(name))),
  )
  const [live, setLive] = useState(capabilities.drafts && !isAsset ? (saved.live ?? false) : false)
  const searched = useSettled(search, SEARCH_DELAY)
  useEffect(() => {
    writeListView(type.name, { search, sort, direction, filters, live })
  }, [type.name, search, sort, direction, filters, live])

  const where: Record<string, string | boolean> = {}
  for (const [name, value] of Object.entries(filters)) {
    if (value === '') continue
    where[name] = name !== '_locale' && type.fields[name]?.kind === 'boolean' ? value === 'true' : value
  }
  const query: Query = {
    from: type.name,
    perspective: live ? 'published' : 'draft',
    // Asset fields as stored: a list needs no URLs, and works without an asset store.
    raw: true,
    orderBy: [{ field: sort, direction }],
    limit,
    count: true,
    ...(Object.keys(where).length ? { where } : {}),
    ...(searched.trim() ? { search: searched.trim() } : {}),
  }
  const imageField = isAsset ? undefined : thumbnailField(type)
  const result = useLoad(async () => {
    const page = await api['documents.query'](query)
    const items = page.items as Row[]
    const drafts = items.filter((row) => row._status === 'draft').map((row) => row._id)
    // Which drafts also have a published version, so a row can say "changed" and not just "draft".
    const published = new Set<string>()
    const asking: Promise<unknown>[] = []
    if (capabilities.drafts && drafts.length && !isAsset)
      asking.push(
        api['documents.query']({
          from: type.name,
          perspective: 'published',
          raw: true,
          where: { _id: { in: drafts } },
          limit: drafts.length,
        }).then((found) => {
          for (const row of found.items as Row[]) published.add(row._id)
        }),
      )
    // The files the rows show, for their tiny previews: one query for the page.
    const files = new Map<string, Row>()
    const refs = imageField ? [...new Set(items.flatMap((row) => refOf(row[imageField]) ?? []))] : []
    if (refs.length && manifest.types.some((entry) => entry.name === ASSET_TYPE))
      asking.push(
        api['documents.query']({
          from: ASSET_TYPE,
          perspective: 'draft',
          raw: true,
          where: { _id: { in: refs } },
          limit: refs.length,
        }).then(
          (found) => {
            for (const row of found.items as Row[]) files.set(row._id, row)
          },
          // Without the files the rows still list, with an empty picture.
          () => {},
        ),
      )
    await Promise.all(asking)
    return { page, published, files }
  }, [JSON.stringify(query), version])
  const rows = (result.data?.page.items ?? []) as Row[]
  const published = result.data?.published ?? new Set<string>()
  const files = result.data?.files ?? new Map<string, Row>()
  const entries = listEntries(rows, manifest, type)
  const total = result.data?.page.count ?? rows.length
  const active = Object.values(filters).filter(Boolean).length + (live ? 1 : 0)
  const byTime = sort === '_updatedAt' || sort === '_createdAt'
  const grouped = entries.length !== rows.length

  const label = isAsset ? t('shell.files') : typeLabel(type)
  const named = typeValues(type)
  const locales = type.localized ? manifest.locales : []
  const startNew = (locale?: string) =>
    navigate(newRoute(type.name, type.localized ? (locale ?? manifest.defaultLocale) : undefined))
  // A document localised per document is started in one language, chosen here, where it is made.
  const newButton = isAsset ? undefined : locales.length > 1 ? (
    <Menu
      trigger={
        <IconButton icon={icons.Plus} label={t('shell.newDocument', named)} data-testid="new-document" />
      }
      items={[
        { kind: 'header', label: t('list.newIn') },
        ...locales.map((locale) => ({
          label: languageName(locale, strings.locale),
          onSelect: () => startNew(locale),
        })),
      ]}
    />
  ) : (
    <IconButton
      icon={icons.Plus}
      label={t('shell.newDocument', named)}
      onClick={() => startNew()}
      data-testid="new-document"
    />
  )

  return (
    <Pane
      className="vs-documents"
      label={isAsset ? t('shell.files') : t('list.label', named)}
      title={label}
      actions={newButton}
    >
      <div className="vs-list-tools">
        <TextInput
          type="search"
          aria-label={t('list.search')}
          placeholder={isAsset ? t('media.search') : t('list.search.placeholder', named)}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setLimit(PAGE)
          }}
        />
        <Popover
          title={t('list.filter')}
          align="end"
          trigger={
            <Button
              size="sm"
              variant="quiet"
              icon={icons.Filter}
              aria-label={active ? t('list.filter.active', { count: active }) : t('list.filter')}
            >
              {active ? String(active) : null}
            </Button>
          }
        >
          <div className="vs-filter-form">
            <Field label={t('list.sortBy')}>
              <Select
                value={sort}
                onChange={(value) => value && setSort(value)}
                options={[
                  { value: '_updatedAt', label: t('list.sort.updated') },
                  { value: '_createdAt', label: t('list.sort.created') },
                  ...sortable.map(([name, field]) => ({ value: name, label: fieldLabel(name, field) })),
                ]}
              />
            </Field>
            <Field label={t('list.order')}>
              <Select
                value={direction}
                onChange={(value) => value && setDirection(value as 'asc' | 'desc')}
                options={[
                  { value: 'asc', label: byTime ? t('list.order.oldest') : t('list.order.ascending') },
                  { value: 'desc', label: byTime ? t('list.order.newest') : t('list.order.descending') },
                ]}
              />
            </Field>
            {capabilities.drafts && !isAsset ? (
              <Field label={t('list.show')}>
                <Select
                  value={live ? 'live' : 'latest'}
                  onChange={(value) => {
                    setLive(value === 'live')
                    setLimit(PAGE)
                  }}
                  options={[
                    { value: 'latest', label: t('list.show.latest') },
                    { value: 'live', label: t('list.show.published') },
                  ]}
                />
              </Field>
            ) : null}
            {type.localized ? (
              <Field label={t('list.language')}>
                <Select
                  value={filters._locale || 'all'}
                  onChange={(value) => {
                    setFilters({ ...filters, _locale: !value || value === 'all' ? '' : value })
                    setLimit(PAGE)
                  }}
                  options={[
                    { value: 'all', label: t('list.all') },
                    ...manifest.locales.map((locale) => ({
                      value: locale,
                      label: languageName(locale, strings.locale),
                    })),
                  ]}
                />
              </Field>
            ) : null}
            {filterable.map(([name, field]) => (
              <Field key={name} label={fieldLabel(name, field)}>
                <Select
                  value={filters[name] || 'all'}
                  onChange={(value) => {
                    setFilters({ ...filters, [name]: !value || value === 'all' ? '' : value })
                    setLimit(PAGE)
                  }}
                  options={[
                    { value: 'all', label: t('list.all') },
                    ...(field.kind === 'boolean'
                      ? [
                          { value: 'true', label: t('list.yes') },
                          { value: 'false', label: t('list.no') },
                        ]
                      : (field.values ?? []).map((value) => ({ value, label: humanize(value) }))),
                  ]}
                />
              </Field>
            ))}
            {active ? (
              <Button
                size="sm"
                variant="quiet"
                onClick={() => {
                  setFilters({})
                  setLive(false)
                  setLimit(PAGE)
                }}
              >
                {t('list.clearFilters')}
              </Button>
            ) : null}
          </div>
        </Popover>
      </div>
      {result.error ? <p className="vs-issues vs-pane-note">{result.error.message}</p> : null}
      <ul className="vs-rows" aria-label={label} aria-busy={result.loading || undefined}>
        {result.loading && !result.data
          ? [0, 1, 2].map((n) => (
              <li key={n} className="vs-list-row vs-list-row-2">
                <Skeleton height={12} width={`${70 - n * 12}%`} />
              </li>
            ))
          : entries.map(({ document: row, versions }) => {
              const chosen = versions.find((version) => version._id === selected)
              const ref = imageField ? refOf(row[imageField]) : undefined
              return (
                <li key={row._id}>
                  <Slot
                    name="DocumentListItem"
                    Default={DocumentListItem}
                    props={{
                      document: row,
                      type,
                      state: capabilities.drafts && !isAsset ? rowState(row, published) : undefined,
                      selected: chosen !== undefined,
                      href: `#${docRoute((chosen ?? row)._id)}`,
                      ...(type.localized ? { translations: versions } : {}),
                      ...(isAsset
                        ? { thumbnail: row }
                        : imageField
                          ? { thumbnail: (ref && files.get(ref)) || null }
                          : {}),
                    }}
                  />
                </li>
              )
            })}
      </ul>
      {!result.loading && rows.length === 0 ? (
        searched || active ? (
          <p className="vs-pane-note vs-muted">{t('list.nothingMatches')}</p>
        ) : (
          <Slot
            name="EmptyState"
            Default={StudioEmptyState}
            props={{
              title: isAsset ? t('media.empty') : t('list.empty', named),
              children: isAsset ? t('media.empty.hint') : t('list.empty.hint'),
            }}
          />
        )
      ) : null}
      <footer className="vs-list-foot">
        <span className="vs-muted" data-testid="count">
          {grouped && total > rows.length
            ? t('list.count.versions', { count: total })
            : isAsset
              ? t('list.count.files', { count: grouped ? entries.length : total })
              : t('list.count', { count: grouped ? entries.length : total })}
        </span>
        {total > rows.length && rows.length > 0 ? (
          <Button size="sm" variant="quiet" onClick={() => setLimit(limit + PAGE)}>
            {t('list.showMore')}
          </Button>
        ) : null}
      </footer>
    </Pane>
  )
}

export function DocumentListItem({
  document,
  type,
  state,
  selected,
  href,
  translations,
  thumbnail,
}: StudioSlotProps['DocumentListItem']) {
  const { manifest } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const incomplete = document._incomplete === true
  const isAsset = document._type === ASSET_TYPE
  const title = isAsset
    ? String(document.filename ?? t('document.asset'))
    : documentTitle(manifest, document, t)
  // The languages this document has, and the ones it lacks, in the schema's order.
  const have = new Set(
    manifest.locales.filter((locale) => translations?.some((version) => version._locale === locale)),
  )
  const missing = manifest.locales.filter((locale) => !have.has(locale))
  const languages =
    translations && manifest.locales.length > 1 ? (
      <span
        className="vs-row-langs"
        role="img"
        aria-label={
          missing.length === 0
            ? t('list.languages.all', { have: [...have].join(', ') })
            : t('list.languages', { have: [...have].join(', '), missing: missing.join(', ') })
        }
      >
        {manifest.locales.map((locale) => (
          <span key={locale} className="vs-row-lang" data-missing={have.has(locale) ? undefined : true}>
            {locale}
          </span>
        ))}
      </span>
    ) : undefined
  const dot = state ? (
    <StatusDot
      state={state}
      label={
        incomplete ? t('list.state.incomplete', { state: t(`ui.state.${state}`) }) : t(`ui.state.${state}`)
      }
    />
  ) : null
  // A row with no picture keeps an empty frame, so the titles of a list stay in line.
  const picture =
    thumbnail === undefined ? null : thumbnail === null ? (
      <span className="vs-thumb vs-row-thumb" />
    ) : (
      <AssetThumb asset={thumbnail} className="vs-row-thumb" />
    )
  return (
    <ListRow
      href={href}
      selected={selected}
      data-document={document._id}
      title={title}
      meta={
        <>
          {typeof document._locale === 'string' && !translations ? `${document._locale} · ` : ''}
          {isAsset ? String(document.mimeType ?? '') : rowMeta(type, document, strings)}
          {incomplete ? ` · ${t('list.incomplete')}` : ''}
        </>
      }
      leading={
        dot || picture ? (
          <>
            {dot}
            {picture}
          </>
        ) : undefined
      }
      {...(languages ? { trailing: languages } : {})}
    />
  )
}
