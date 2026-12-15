/** The drafts and media screens. The document list is in `list.tsx`. */
import { useId, useRef, useState } from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, findType, typeLabel } from '../model.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { AssetThumb, formatSize } from './pickers.js'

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
  const { api, assets, uploader, version, bump } = useStudio()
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
        await uploader.upload({
          file,
          filename: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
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
