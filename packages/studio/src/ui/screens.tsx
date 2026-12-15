/** The drafts and media screens. The document list is in `list.tsx`. */
import { Banner, Button, cx, EmptyState, icons, Select, TextInput, useToast } from '@vandra/ui'
import { useState } from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, findType, typeLabel } from '../model.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { AssetThumb, formatSize, UploadButton, useDropFiles, useUpload } from './pickers.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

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

const KINDS = [
  { value: 'all', label: 'All files' },
  { value: 'image', label: 'Images' },
  { value: 'other', label: 'Other files' },
]

/**
 * The media library: every asset, newest first, with search, a filter by
 * kind, and upload by button or by dropping files anywhere on the screen.
 */
export function MediaScreen() {
  const { api, assets, version } = useStudio()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const toast = useToast()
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
  const upload = useUpload((ids) =>
    toast({ title: ids.length === 1 ? 'Uploaded 1 file' : `Uploaded ${ids.length} files`, tone: 'ok' }),
  )
  const drop = useDropFiles((files) => void upload.run(files), assets)
  const all = (result.data?.items ?? []) as Row[]
  const image = (row: Row) => typeof row.mimeType === 'string' && row.mimeType.startsWith('image/')
  const rows = all.filter((row) => kind === 'all' || (kind === 'image') === image(row))
  const total = result.data?.count

  return (
    <section
      className={cx('vs-media-screen', drop.over && 'vs-drop-over')}
      aria-label="Media"
      {...drop.handlers}
    >
      <header className="vs-screen-head">
        <div>
          <h1>Media</h1>
          <p className="vs-muted">
            {assets
              ? typeof total === 'number'
                ? `${total} ${total === 1 ? 'file' : 'files'}. Drop files anywhere here to upload them.`
                : 'Drop files anywhere here to upload them.'
              : 'No asset store is configured, so files cannot be uploaded here.'}
          </p>
        </div>
        {assets ? (
          <UploadButton
            variant="primary"
            multiple
            busy={upload.busy}
            onFiles={(files) => void upload.run(files)}
          />
        ) : null}
      </header>
      <div className="vs-media-tools">
        <TextInput
          type="search"
          placeholder="Search by name"
          aria-label="Search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select
          aria-label="Kind of file"
          value={kind}
          options={KINDS}
          onChange={(next) => setKind(next ?? 'all')}
        />
      </div>
      {upload.problem ? (
        <Banner
          tone="danger"
          actions={
            <Button size="sm" variant="quiet" onClick={upload.clear}>
              Dismiss
            </Button>
          }
        >
          {upload.problem}
        </Banner>
      ) : null}
      {result.error ? <Banner tone="danger">{result.error.message}</Banner> : null}
      {rows.length ? (
        <ul className="vs-media" aria-busy={result.loading || undefined}>
          {rows.map((row) => (
            <li key={row._id}>
              <a href={`#/doc/${row._id}`} className="vs-media-card">
                <AssetThumb asset={row} />
                <span className="vs-media-name">{String(row.filename ?? row._id)}</span>
                <span className="vs-media-meta">
                  {[
                    formatSize(row.size),
                    row.width && row.height ? `${String(row.width)} × ${String(row.height)}` : '',
                    row._status === 'draft' ? 'not yet used' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : result.loading ? null : (
        <EmptyState
          icon={icons.Image}
          title={search.trim() || kind !== 'all' ? 'Nothing matches' : 'No files yet'}
          {...(assets && !search.trim() && kind === 'all'
            ? {
                action: (
                  <UploadButton multiple busy={upload.busy} onFiles={(files) => void upload.run(files)} />
                ),
              }
            : {})}
        >
          {search.trim() || kind !== 'all'
            ? 'Try another search or kind.'
            : 'Uploaded images and files are listed here, and can be used in any asset field.'}
        </EmptyState>
      )}
    </section>
  )
}
