/** The list, drafts and media screens. */
import type { Query, TypeManifest } from '@vandra/core'
import { useId, useRef, useState } from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, fieldLabel, findType, humanize, titleField, typeLabel } from '../model.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { AssetThumb, formatSize } from './pickers.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

const PAGE = 25
const SORTABLE = new Set(['string', 'number', 'boolean', 'datetime', 'date', 'enum'])

function StatusBadge({ row }: { row: Row }) {
  const { capabilities } = useStudio()
  if (!capabilities.drafts) return null
  const draft = row._status === 'draft'
  return (
    <span className={`vs-badge${draft ? '' : ' vs-badge-ok'}`}>
      {draft ? (row._incomplete ? 'Draft, incomplete' : 'Draft') : 'Published'}
    </span>
  )
}

/** A link that starts a new document. The last part keeps two new documents of one type apart. */
export function newRoute(type: string, locale?: string): string {
  return `/new/${type}/${locale ?? '-'}/${Date.now().toString(36)}`
}

export function DocumentList({ type }: { type: TypeManifest }) {
  const { api, manifest, capabilities, version, navigate } = useStudio()
  const hint = type.studio?.orderBy
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState(hint?.field ?? '_updatedAt')
  const [direction, setDirection] = useState<'asc' | 'desc'>(hint?.direction ?? (hint ? 'asc' : 'desc'))
  const [page, setPage] = useState(0)
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [live, setLive] = useState(false)
  const [newLocale, setNewLocale] = useState(manifest.defaultLocale ?? manifest.locales[0] ?? '')
  const searchId = useId()
  const sortId = useId()

  const title = titleField(type)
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
    limit: PAGE,
    offset: page * PAGE,
    count: true,
    ...(Object.keys(where).length ? { where } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  }
  const result = useLoad(() => api['documents.query'](query), [JSON.stringify(query), version])
  const rows = (result.data?.items ?? []) as Row[]
  const total = result.data?.count ?? rows.length
  const reset = () => setPage(0)

  return (
    <section className="vs-list-screen">
      <header className="vs-editor-head">
        <div>
          <h1>{typeLabel(type)}</h1>
          {type.description ? <p className="vs-help">{type.description}</p> : null}
        </div>
        <div className="vs-actions">
          {type.localized && manifest.locales.length > 1 ? (
            <select
              className="vs-input vs-input-auto"
              aria-label="Language of the new document"
              value={newLocale}
              onChange={(event) => setNewLocale(event.target.value)}
            >
              {manifest.locales.map((locale) => (
                <option key={locale}>{locale}</option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            className="vs-button vs-button-primary"
            onClick={() => navigate(newRoute(type.name, type.localized ? newLocale : undefined))}
          >
            New {typeLabel(type).toLowerCase()}
          </button>
        </div>
      </header>

      <div className="vs-filters">
        <span>
          <label className="vs-label" htmlFor={searchId}>
            Search
          </label>
          <input
            id={searchId}
            className="vs-input"
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              reset()
            }}
          />
        </span>
        <span>
          <label className="vs-label" htmlFor={sortId}>
            Sort by
          </label>
          <span className="vs-row">
            <select
              id={sortId}
              className="vs-input vs-input-auto"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="_updatedAt">Last changed</option>
              <option value="_createdAt">Created</option>
              {sortable.map(([name, field]) => (
                <option key={name} value={name}>
                  {fieldLabel(name, field)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="vs-button"
              aria-label={
                direction === 'asc' ? 'Ascending. Switch to descending' : 'Descending. Switch to ascending'
              }
              onClick={() => setDirection(direction === 'asc' ? 'desc' : 'asc')}
            >
              {direction === 'asc' ? '↑' : '↓'}
            </button>
          </span>
        </span>
        {capabilities.drafts ? (
          <FilterSelect
            label="Show"
            value={live ? 'live' : ''}
            options={[
              ['', 'Latest versions'],
              ['live', 'Published only'],
            ]}
            onChange={(value) => {
              setLive(value === 'live')
              reset()
            }}
          />
        ) : null}
        {type.localized ? (
          <FilterSelect
            label="Language"
            value={filters._locale ?? ''}
            options={[['', 'All'], ...manifest.locales.map((locale): [string, string] => [locale, locale])]}
            onChange={(value) => {
              setFilters({ ...filters, _locale: value })
              reset()
            }}
          />
        ) : null}
        {filterable.map(([name, field]) => (
          <FilterSelect
            key={name}
            label={fieldLabel(name, field)}
            value={filters[name] ?? ''}
            options={[
              ['', 'All'],
              ...(field.kind === 'boolean'
                ? ([
                    ['true', 'Yes'],
                    ['false', 'No'],
                  ] as Array<[string, string]>)
                : (field.values ?? []).map((value): [string, string] => [value, humanize(value)])),
            ]}
            onChange={(value) => {
              setFilters({ ...filters, [name]: value })
              reset()
            }}
          />
        ))}
      </div>

      {result.error ? <p className="vs-issues">{result.error.message}</p> : null}
      <table className="vs-table">
        <thead>
          <tr>
            <th scope="col">{title ? fieldLabel(title, type.fields[title]!) : 'Document'}</th>
            {type.localized ? <th scope="col">Language</th> : null}
            {capabilities.drafts ? <th scope="col">Status</th> : null}
            <th scope="col">Last changed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row._id}>
              <td>
                <a href={`#/doc/${row._id}`}>{documentTitle(manifest, row)}</a>
              </td>
              {type.localized ? <td>{String(row._locale ?? '')}</td> : null}
              {capabilities.drafts ? (
                <td>
                  <StatusBadge row={row} />
                </td>
              ) : null}
              <td className="vs-muted">{formatTime(row._updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!result.loading && rows.length === 0 ? (
        <p className="vs-empty">
          {search || Object.values(filters).some(Boolean) || live
            ? 'Nothing matches.'
            : `No ${typeLabel(type).toLowerCase()} documents yet.`}
        </p>
      ) : null}
      <footer className="vs-pager">
        <span className="vs-muted" data-testid="count">
          {total} {total === 1 ? 'document' : 'documents'}
        </span>
        {total > PAGE ? (
          <span className="vs-row">
            <button
              type="button"
              className="vs-button"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <span className="vs-muted">
              Page {page + 1} of {Math.ceil(total / PAGE)}
            </span>
            <button
              type="button"
              className="vs-button"
              disabled={(page + 1) * PAGE >= total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </span>
        ) : null}
      </footer>
    </section>
  )
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: Array<[string, string]>
  onChange(value: string): void
}) {
  const id = useId()
  return (
    <span>
      <label className="vs-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="vs-input vs-input-auto"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </span>
  )
}

/** The types whose drafts count as unpublished changes. An upload is published with the document that uses it. */
function draftTypes(manifest: { types: Array<{ name: string }> }): string[] {
  return manifest.types.map((type) => type.name).filter((name) => name !== ASSET_TYPE)
}

/** How many documents have unpublished changes. The server counts them and none is read. */
export function useDraftCount() {
  const { api, manifest, capabilities, version } = useStudio()
  const types = draftTypes(manifest)
  return useLoad(async () => {
    if (!capabilities.drafts || types.length === 0) return 0
    const result = await api['documents.query']({
      from: types,
      perspective: 'draft',
      where: { _status: 'draft' },
      limit: 0,
      count: true,
    })
    return result.count ?? 0
  }, [version, types.join(',')])
}

const DRAFTS_PAGE = 200

/** Every document with unpublished changes, across types, read a page at a time until there are no more. */
export function useDrafts() {
  const { api, manifest, capabilities, version } = useStudio()
  const types = draftTypes(manifest)
  return useLoad(async () => {
    const rows: Row[] = []
    if (!capabilities.drafts || types.length === 0) return rows
    let cursor: string | undefined
    do {
      const result = await api['documents.query']({
        from: types,
        perspective: 'draft',
        where: { _status: 'draft' },
        raw: true,
        orderBy: [{ field: '_updatedAt', direction: 'desc' }],
        limit: DRAFTS_PAGE,
        ...(cursor ? { cursor } : {}),
      })
      rows.push(...(result.items as Row[]))
      cursor = result.cursor
    } while (cursor)
    return rows
  }, [version, types.join(',')])
}

export function DraftsScreen() {
  const { api, manifest, bump } = useStudio()
  const drafts = useDrafts()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ message: string; lines: string[] }>()
  const rows = drafts.data ?? []
  const ready = rows.filter((row) => !row._incomplete)

  const publishAll = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      await api['documents.publish']({ documents: ready.map((row) => ({ id: row._id })) })
      bump()
    } catch (error) {
      const failed = toStudioError(error)
      const issues = Array.isArray(failed.details?.issues)
        ? (failed.details.issues as Array<{ id?: string; message: string }>)
        : []
      setProblem({
        message: failed.message,
        lines: issues.map((issue) => `${issue.id ? `${issue.id}: ` : ''}${issue.message}`),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="vs-list-screen">
      <header className="vs-editor-head">
        <div>
          <h1>Unpublished changes</h1>
          <p className="vs-help">
            Drafts are saved as you type and are not live. Publishing makes them the published versions.
          </p>
        </div>
        <div className="vs-actions">
          <button
            type="button"
            className="vs-button vs-button-primary"
            disabled={busy || ready.length === 0}
            onClick={() => void publishAll()}
          >
            Publish {ready.length} ready {ready.length === 1 ? 'draft' : 'drafts'}
          </button>
        </div>
      </header>
      {problem ? (
        <div className="vs-banner vs-banner-danger" role="alert">
          <p>{problem.message}</p>
          <ul>
            {problem.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <table className="vs-table">
        <thead>
          <tr>
            <th scope="col">Document</th>
            <th scope="col">Type</th>
            <th scope="col">Status</th>
            <th scope="col">Last changed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const type = findType(manifest, row._type)
            return (
              <tr key={row._id}>
                <td>
                  <a href={`#/doc/${row._id}`}>{documentTitle(manifest, row)}</a>
                </td>
                <td>{type ? typeLabel(type) : row._type}</td>
                <td>
                  <StatusBadge row={row} />
                </td>
                <td className="vs-muted">{formatTime(row._updatedAt)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!drafts.loading && rows.length === 0 ? <p className="vs-empty">Everything is published.</p> : null}
    </section>
  )
}

/** Width, height and a tiny preview, computed here so the server needs no image library (spec section 03). */
async function measure(file: File): Promise<{ width?: number; height?: number; lqip?: string }> {
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return {}
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = bitmap
    const scale = 20 / Math.max(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return { width, height, lqip: canvas.toDataURL('image/webp', 0.4) }
  } catch {
    return {}
  }
}

export function MediaScreen() {
  const { api, assets, version, bump } = useStudio()
  const [search, setSearch] = useState('')
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const searchId = useId()
  const result = useLoad(
    () =>
      api['documents.query']({
        from: ASSET_TYPE,
        perspective: 'draft',
        raw: true,
        orderBy: [{ field: '_updatedAt', direction: 'desc' }],
        limit: 200,
        count: true,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    [search, version],
  )
  const rows = (result.data?.items ?? []) as Row[]
  const upload = async (files: FileList | null) => {
    if (!files) return
    setBusy(true)
    setProblem(undefined)
    try {
      for (const file of Array.from(files)) {
        await api['assets.upload']({
          filename: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
          body: file,
          fields: await measure(file),
        })
      }
      bump()
    } catch (error) {
      setProblem(toStudioError(error).message)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <section className="vs-list-screen">
      <header className="vs-editor-head">
        <div>
          <h1>Media</h1>
          {assets ? null : (
            <p className="vs-help">No asset store is configured, so files cannot be uploaded here.</p>
          )}
        </div>
        {assets ? (
          <div className="vs-actions">
            <input
              ref={input}
              type="file"
              multiple
              className="vs-visually-hidden"
              aria-label="Files to upload"
              onChange={(event) => void upload(event.target.files)}
            />
            <button
              type="button"
              className="vs-button vs-button-primary"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              {busy ? 'Uploading…' : 'Upload'}
            </button>
          </div>
        ) : null}
      </header>
      <div className="vs-filters">
        <span>
          <label className="vs-label" htmlFor={searchId}>
            Search
          </label>
          <input
            id={searchId}
            className="vs-input"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </span>
      </div>
      {problem ? <p className="vs-issues">{problem}</p> : null}
      {result.error ? <p className="vs-issues">{result.error.message}</p> : null}
      <ul className="vs-media">
        {rows.map((row) => (
          <li key={row._id}>
            <a href={`#/doc/${row._id}`} className="vs-media-card">
              <AssetThumb asset={row} />
              <span className="vs-media-name">{String(row.filename ?? row._id)}</span>
              <span className="vs-muted">
                {formatSize(row.size)}
                {row._status === 'draft' ? ' · not yet used' : ''}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {!result.loading && rows.length === 0 ? <p className="vs-empty">No files yet.</p> : null}
    </section>
  )
}
