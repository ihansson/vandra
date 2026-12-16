/** The drafts and media screens. The document list is in `list.tsx`. */
import { Banner, Button, cx, EmptyState, icons, Select, TextInput, useStrings, useToast } from '@vandra/ui'
import { useState } from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, findType, typeLabel } from '../model.js'
import { translator, useT } from '../strings/index.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { AssetThumb, formatSize, UploadButton, useDropFiles, useUpload } from './pickers.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

function StatusBadge({ row }: { row: Row }) {
  const { capabilities } = useStudio()
  const t = useT()
  if (!capabilities.drafts) return null
  const draft = row._status === 'draft'
  return (
    <span className={`vs-badge${draft ? '' : ' vs-badge-ok'}`}>
      {draft
        ? row._incomplete
          ? t('list.state.incomplete', { state: t('ui.state.draft') })
          : t('ui.state.draft')
        : t('ui.state.published')}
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
  const strings = useStrings()
  const t = translator(strings)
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
          <h1>{t('shell.drafts')}</h1>
          <p className="vs-help">{t('drafts.help')}</p>
        </div>
        <div className="vs-actions">
          <button
            type="button"
            className="vs-button vs-button-primary"
            disabled={busy || ready.length === 0}
            onClick={() => void publishAll()}
          >
            {t('drafts.publishReady', { count: ready.length })}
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
            <th scope="col">{t('drafts.column.document')}</th>
            <th scope="col">{t('drafts.column.type')}</th>
            <th scope="col">{t('drafts.column.status')}</th>
            <th scope="col">{t('list.sort.updated')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const type = findType(manifest, row._type)
            return (
              <tr key={row._id}>
                <td>
                  <a href={`#/doc/${row._id}`}>{documentTitle(manifest, row, t)}</a>
                </td>
                <td>{type ? typeLabel(type) : row._type}</td>
                <td>
                  <StatusBadge row={row} />
                </td>
                <td className="vs-muted">{formatTime(row._updatedAt, strings)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!drafts.loading && rows.length === 0 ? <p className="vs-empty">{t('drafts.none')}</p> : null}
    </section>
  )
}

const KINDS = ['all', 'image', 'other'] as const

/**
 * The media library: every asset, newest first, with search, a filter by
 * kind, and upload by button or by dropping files anywhere on the screen.
 */
export function MediaScreen() {
  const { api, assets, version } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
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
  const upload = useUpload((ids) => toast({ title: t('media.uploaded', { count: ids.length }), tone: 'ok' }))
  const drop = useDropFiles((files) => void upload.run(files), assets)
  const all = (result.data?.items ?? []) as Row[]
  const image = (row: Row) => typeof row.mimeType === 'string' && row.mimeType.startsWith('image/')
  const rows = all.filter((row) => kind === 'all' || (kind === 'image') === image(row))
  const total = result.data?.count

  return (
    <section
      className={cx('vs-media-screen', drop.over && 'vs-drop-over')}
      aria-label={t('shell.media')}
      {...drop.handlers}
    >
      <header className="vs-screen-head">
        <div>
          <h1>{t('shell.media')}</h1>
          <p className="vs-muted">
            {assets
              ? typeof total === 'number'
                ? t('media.countDrop', { count: total })
                : t('media.drop')
              : t('media.noStore')}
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
          placeholder={t('media.search')}
          aria-label={t('list.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select
          aria-label={t('media.kind')}
          value={kind}
          options={KINDS.map((value) => ({ value, label: t(`media.kind.${value}`) }))}
          onChange={(next) => setKind(next ?? 'all')}
        />
      </div>
      {upload.problem ? (
        <Banner
          tone="danger"
          actions={
            <Button size="sm" variant="quiet" onClick={upload.clear}>
              {t('ui.dismiss')}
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
                    formatSize(row.size, strings),
                    row.width && row.height ? `${String(row.width)} × ${String(row.height)}` : '',
                    row._status === 'draft' ? t('media.notUsed') : '',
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
          title={search.trim() || kind !== 'all' ? t('media.nothingMatches') : t('media.empty')}
          {...(assets && !search.trim() && kind === 'all'
            ? {
                action: (
                  <UploadButton multiple busy={upload.busy} onFiles={(files) => void upload.run(files)} />
                ),
              }
            : {})}
        >
          {search.trim() || kind !== 'all' ? t('media.nothingMatches.hint') : t('media.empty.hint')}
        </EmptyState>
      )}
    </section>
  )
}
