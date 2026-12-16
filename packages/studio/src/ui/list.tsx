/** The middle pane: the documents of one type, with search, filters and sort. */
import type { Query, TypeManifest } from '@vandra/core'
import {
  Button,
  Field,
  IconButton,
  icons,
  ListRow,
  Pane,
  Popover,
  Select,
  Skeleton,
  StatusDot,
  type Strings,
  TextInput,
  useStrings,
} from '@vandra/ui'
import { useState } from 'react'
import { documentTitle, fieldLabel, humanize, typeLabel, typeValues } from '../model.js'
import { Slot, type StudioSlotProps } from '../slots.js'
import { englishStrings, translator } from '../strings/index.js'
import { useLoad, useStudio } from './context.js'
import { docRoute, newRoute } from './navigation.js'
import { StudioEmptyState } from './parts.js'

export type Row = Record<string, unknown> & { _id: string; _type: string }

const PAGE = 50
const SORTABLE = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])

/** How a row's state reads: a draft never published, published with changes, or published. */
export type RowState = 'draft' | 'changed' | 'published'

export function rowState(row: Row, published: ReadonlySet<string>): RowState {
  if (row._status !== 'draft') return 'published'
  return published.has(row._id) ? 'changed' : 'draft'
}

/** How long ago, in words, for list rows. Older than a week, the date. */
export function relativeTime(value: unknown, now = Date.now(), strings: Strings = englishStrings): string {
  if (typeof value !== 'string' || !value) return ''
  const time = Date.parse(value)
  if (Number.isNaN(time)) return ''
  const t = translator(strings)
  const seconds = Math.round((now - time) / 1000)
  if (seconds < 45) return t('time.justNow')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t('time.minutesAgo', { count: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('time.hoursAgo', { count: hours })
  const days = Math.round(hours / 24)
  if (days < 7) return t('time.daysAgo', { count: days })
  return strings.date(time, { dateStyle: 'medium' })
}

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

export function DocumentListPane({ type, selected }: StudioSlotProps['DocumentList']) {
  const { api, manifest, capabilities, version, navigate } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const hint = type.studio?.orderBy
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(hint?.field ?? '_updatedAt')
  const [direction, setDirection] = useState<'asc' | 'desc'>(hint?.direction ?? (hint ? 'asc' : 'desc'))
  const [limit, setLimit] = useState(PAGE)
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [live, setLive] = useState(false)
  const [newLocale, setNewLocale] = useState(manifest.defaultLocale ?? manifest.locales[0] ?? '')

  const sortable = Object.entries(type.fields).filter(
    ([, field]) => SORTABLE.has(field.kind) && !field.localized,
  )
  const filterable = Object.entries(type.fields)
    .filter(([, field]) => (field.kind === 'enum' || field.kind === 'boolean') && !field.localized)
    .slice(0, 3)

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
    ...(search.trim() ? { search: search.trim() } : {}),
  }
  const result = useLoad(async () => {
    const page = await api['documents.query'](query)
    const drafts = (page.items as Row[]).filter((row) => row._status === 'draft').map((row) => row._id)
    // Which drafts also have a published version, so a row can say "changed" and not just "draft".
    const published = new Set<string>()
    if (capabilities.drafts && drafts.length) {
      const found = await api['documents.query']({
        from: type.name,
        perspective: 'published',
        raw: true,
        where: { _id: { in: drafts } },
        limit: drafts.length,
      })
      for (const row of found.items as Row[]) published.add(row._id)
    }
    return { page, published }
  }, [JSON.stringify(query), version])
  const rows = (result.data?.page.items ?? []) as Row[]
  const published = result.data?.published ?? new Set<string>()
  const total = result.data?.page.count ?? rows.length
  const active = Object.values(filters).filter(Boolean).length + (live ? 1 : 0)
  const byTime = sort === '_updatedAt' || sort === '_createdAt'

  const startNew = () => navigate(newRoute(type.name, type.localized ? newLocale : undefined))
  const label = typeLabel(type)
  const named = typeValues(type)

  return (
    <Pane
      className="vs-documents"
      label={t('list.label', named)}
      title={label}
      actions={<IconButton icon={icons.Plus} label={t('shell.newDocument', named)} onClick={startNew} />}
    >
      <div className="vs-list-tools">
        <TextInput
          type="search"
          aria-label={t('list.search')}
          placeholder={t('list.search.placeholder', named)}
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
            {capabilities.drafts ? (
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
                    ...manifest.locales.map((locale) => ({ value: locale, label: locale })),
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
            {type.localized && manifest.locales.length > 1 ? (
              <Field label={t('list.newLanguage')}>
                <Select
                  value={newLocale}
                  onChange={(value) => value && setNewLocale(value)}
                  options={manifest.locales.map((locale) => ({ value: locale, label: locale }))}
                />
              </Field>
            ) : null}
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
          : rows.map((row) => (
              <li key={row._id}>
                <Slot
                  name="DocumentListItem"
                  Default={DocumentListItem}
                  props={{
                    document: row,
                    type,
                    state: capabilities.drafts ? rowState(row, published) : undefined,
                    selected: row._id === selected,
                    href: `#${docRoute(row._id)}`,
                  }}
                />
              </li>
            ))}
      </ul>
      {!result.loading && rows.length === 0 ? (
        search || active ? (
          <p className="vs-pane-note vs-muted">{t('list.nothingMatches')}</p>
        ) : (
          <Slot
            name="EmptyState"
            Default={StudioEmptyState}
            props={{
              title: t('list.empty', named),
              children: t('list.empty.hint'),
            }}
          />
        )
      ) : null}
      <footer className="vs-list-foot">
        <span className="vs-muted" data-testid="count">
          {t('list.count', { count: total })}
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
}: StudioSlotProps['DocumentListItem']) {
  const { manifest } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const incomplete = document._incomplete === true
  return (
    <ListRow
      href={href}
      selected={selected}
      data-document={document._id}
      title={documentTitle(manifest, document, t)}
      meta={
        <>
          {typeof document._locale === 'string' ? `${document._locale} · ` : ''}
          {rowMeta(type, document, strings)}
          {incomplete ? ` · ${t('list.incomplete')}` : ''}
        </>
      }
      leading={
        state ? (
          <StatusDot
            state={state}
            label={
              incomplete
                ? t('list.state.incomplete', { state: t(`ui.state.${state}`) })
                : t(`ui.state.${state}`)
            }
          />
        ) : undefined
      }
    />
  )
}
