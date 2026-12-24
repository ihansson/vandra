/** The drafts and media screens. The document list is in `list.tsx`. */
import {
  Banner,
  Button,
  Checkbox,
  cx,
  Dialog,
  EmptyState,
  icons,
  ListRow,
  Select,
  Skeleton,
  StatusDot,
  TextInput,
  useStrings,
  useToast,
} from '@vandracms/ui'
import { type ReactNode, useState } from 'react'
import { toStudioError } from '../adapter.js'
import { ASSET_TYPE, documentTitle, findType, typeLabel } from '../model.js'
import { translator } from '../strings/index.js'
import { relativeTime, useLoad, useNow, useStudio } from './context.js'
import { docRoute } from './navigation.js'
import { AssetThumb, formatSize, UploadButton, useDropFiles, useUpload } from './pickers.js'

type Row = Record<string, unknown> & { _id: string; _type: string }

/** Which ids are chosen, kept to those still on the screen. */
function useSelection(visible: readonly string[]) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const shown = new Set(visible)
  const selected = new Set([...chosen].filter((id) => shown.has(id)))
  return {
    selected,
    has: (id: string) => selected.has(id),
    toggle: (id: string, on: boolean) =>
      setChosen((current) => {
        const next = new Set([...current].filter((one) => shown.has(one)))
        if (on) next.add(id)
        else next.delete(id)
        return next
      }),
    all: (on: boolean) => setChosen(on ? new Set(visible) : new Set()),
    clear: () => setChosen(new Set()),
  }
}

/**
 * The bar over a list once something is chosen: how many, a box for all of
 * them, and the actions the person may take on them.
 */
function SelectionBar({
  count,
  total,
  onAll,
  children,
  label,
}: {
  count: number
  total: number
  onAll: (on: boolean) => void
  children?: ReactNode
  label: string
}) {
  const strings = useStrings()
  const t = translator(strings)
  return (
    <div className="vs-select-bar" role="toolbar" aria-label={label} data-testid="selection-bar">
      <Checkbox
        checked={count > 0 && count === total}
        indeterminate={count > 0 && count < total}
        onChange={(on) => onAll(on)}
        label={count ? t('select.count', { count }) : t('select.all', { count: total })}
      />
      {count ? <div className="vs-select-actions">{children}</div> : null}
    </div>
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
  const { api, manifest, bump, capabilities, permissions, version } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const now = useNow(60_000)
  const drafts = useDrafts()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ message: string; lines: string[] }>()
  const rows = drafts.data ?? []
  const ready = rows.filter((row) => !row._incomplete)
  const held = rows.length - ready.length
  const selection = useSelection(ready.map((row) => row._id))
  const mayPublish = permissions.has('documents.publish')
  // Which drafts also have a published version, so a row says "changed" and not just "draft".
  const published = useLoad(async () => {
    const found = new Set<string>()
    const ids = rows.map((row) => row._id)
    if (!capabilities.drafts || ids.length === 0) return found
    for (let start = 0; start < ids.length; start += 200) {
      const page = await api['documents.query']({
        from: [...new Set(rows.map((row) => row._type))],
        perspective: 'published',
        raw: true,
        where: { _id: { in: ids.slice(start, start + 200) } },
        limit: 200,
      })
      for (const row of page.items as Row[]) found.add(row._id)
    }
    return found
  }, [rows.map((row) => row._id).join(','), version])

  const publish = async (ids: readonly string[]) => {
    setBusy(true)
    setProblem(undefined)
    try {
      await api['documents.publish']({ documents: ids.map((id) => ({ id })) })
      selection.clear()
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

  const chosen = [...selection.selected]
  return (
    <section className="vs-list-screen vs-drafts-screen">
      <header className="vs-screen-head">
        <div>
          <h1>{t('shell.drafts')}</h1>
          <p className="vs-help">{t('drafts.help')}</p>
        </div>
        {mayPublish && ready.length ? (
          <Button
            variant="primary"
            busy={busy}
            onClick={() => void publish(chosen.length ? chosen : ready.map((row) => row._id))}
          >
            {chosen.length
              ? t('drafts.publishSelected', { count: chosen.length })
              : t('drafts.publishReady', { count: ready.length })}
          </Button>
        ) : null}
      </header>
      {problem ? (
        <Banner tone="danger" title={problem.message}>
          {problem.lines.length ? (
            <ul>
              {problem.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </Banner>
      ) : null}
      {drafts.error ? <Banner tone="danger">{drafts.error.message}</Banner> : null}
      {rows.length && held ? (
        <p className="vs-muted" data-testid="drafts-held">
          {ready.length ? t('drafts.someHeld', { count: held }) : t('drafts.noneReady', { count: held })}
        </p>
      ) : null}
      {mayPublish && ready.length > 1 ? (
        <SelectionBar
          label={t('drafts.selection')}
          count={chosen.length}
          total={ready.length}
          onAll={selection.all}
        >
          <Button size="sm" variant="quiet" onClick={selection.clear}>
            {t('select.clear')}
          </Button>
        </SelectionBar>
      ) : null}
      {drafts.loading && !drafts.data ? (
        <ul className="vs-rows vs-drafts" aria-busy="true">
          {[0, 1, 2].map((n) => (
            <li key={n} className="vs-list-row vs-list-row-2">
              <Skeleton height={12} width={`${70 - n * 12}%`} />
            </li>
          ))}
        </ul>
      ) : rows.length ? (
        <ul className="vs-rows vs-drafts" aria-label={t('shell.drafts')} data-testid="drafts">
          {rows.map((row) => {
            const type = findType(manifest, row._type)
            const incomplete = row._incomplete === true
            const state = published.data?.has(row._id) ? 'changed' : 'draft'
            const title = documentTitle(manifest, row, t)
            return (
              <li key={row._id} className="vs-pick-row" data-document={row._id}>
                {mayPublish && ready.length > 1 ? (
                  incomplete ? (
                    <span className="vs-pick-gap" aria-hidden />
                  ) : (
                    <Checkbox
                      checked={selection.has(row._id)}
                      onChange={(on) => selection.toggle(row._id, on)}
                      label={<span className="vs-visually-hidden">{t('select.one', { name: title })}</span>}
                    />
                  )
                ) : null}
                <ListRow
                  href={`#${docRoute(row._id)}`}
                  title={title}
                  meta={[
                    type ? typeLabel(type) : row._type,
                    relativeTime(row._updatedAt, now, strings),
                    incomplete ? t('drafts.hasProblems') : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  leading={
                    <StatusDot
                      state={state}
                      label={
                        incomplete
                          ? t('list.state.incomplete', { state: t(`ui.state.${state}`) })
                          : t(`ui.state.${state}`)
                      }
                    />
                  }
                />
              </li>
            )
          })}
        </ul>
      ) : drafts.error ? null : (
        <EmptyState icon={icons.Check} title={t('drafts.none')}>
          {t('drafts.none.hint')}
        </EmptyState>
      )}
    </section>
  )
}

const KINDS = ['all', 'image', 'other'] as const
const SORTS = {
  newest: { field: '_createdAt', direction: 'desc' },
  oldest: { field: '_createdAt', direction: 'asc' },
  name: { field: 'filename', direction: 'asc' },
  largest: { field: 'size', direction: 'desc' },
} as const
type Sort = keyof typeof SORTS
const USES = ['all', 'unused'] as const

/** Runs `work` over `items`, a few at a time. */
async function inTurns<T, R>(items: readonly T[], work: (item: T) => Promise<R>, width = 6): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const lane = async () => {
    while (next < items.length) {
      const at = next++
      out[at] = await work(items[at]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane))
  return out
}

/**
 * The media library: every asset, with search, a filter by kind and by use,
 * a sort, selection to delete many, and upload by button or by dropping
 * files anywhere on the screen.
 */
export function MediaScreen() {
  const { api, assets, version, bump, permissions } = useStudio()
  const strings = useStrings()
  const t = translator(strings)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [sort, setSort] = useState<Sort>('newest')
  const [use, setUse] = useState<(typeof USES)[number]>('all')
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const toast = useToast()
  const result = useLoad(
    () =>
      api['documents.query']({
        from: ASSET_TYPE,
        perspective: 'draft',
        raw: true,
        orderBy: [{ ...SORTS[sort] }, { field: '_id', direction: 'asc' }],
        limit: 200,
        count: true,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    [search, sort, version],
  )
  const upload = useUpload((ids) => toast({ title: t('media.uploaded', { count: ids.length }), tone: 'ok' }))
  const drop = useDropFiles((files) => void upload.run(files), assets)
  const all = (result.data?.items ?? []) as Row[]
  const image = (row: Row) => typeof row.mimeType === 'string' && row.mimeType.startsWith('image/')
  const ofKind = all.filter((row) => kind === 'all' || (kind === 'image') === image(row))
  // "Not used" asks the server which of the files shown no document references.
  const unused = useLoad(async () => {
    if (use !== 'unused') return undefined
    const ids = ofKind.map((row) => row._id)
    const used = await inTurns(ids, async (id) => {
      const answer = await api['documents.usedBy']({ id, limit: 1 })
      return answer.items.length > 0
    })
    return new Set(ids.filter((_, at) => !used[at]))
  }, [use, ofKind.map((row) => row._id).join(','), version])
  const rows = use === 'unused' ? ofKind.filter((row) => unused.data?.has(row._id)) : ofKind
  const total = result.data?.count
  const selection = useSelection(rows.map((row) => row._id))
  const mayDelete = permissions.has('documents.delete')
  const filtered = Boolean(search.trim()) || kind !== 'all' || use !== 'all'
  const loading = result.loading || (use === 'unused' && unused.loading)

  const remove = async () => {
    const ids = [...selection.selected]
    setDeleting(true)
    const outcome = await inTurns(
      ids,
      async (id) => {
        try {
          await api['documents.delete']({ id })
          return 'deleted' as const
        } catch (error) {
          const failed = toStudioError(error)
          return failed.code === 'conflict' && failed.details?.reason === 'referenced'
            ? ('used' as const)
            : failed.message
        }
      },
      3,
    )
    setDeleting(false)
    setConfirming(false)
    selection.clear()
    bump()
    const deleted = outcome.filter((one) => one === 'deleted').length
    const used = outcome.filter((one) => one === 'used').length
    const other = outcome.find((one) => one !== 'deleted' && one !== 'used')
    if (deleted) toast({ title: t('media.deleted', { count: deleted }), tone: 'ok' })
    if (used) toast({ title: t('media.keptUsed', { count: used }), tone: 'warn' })
    if (other) toast({ title: other, tone: 'danger' })
  }

  const chosen = selection.selected.size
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
        <Select
          aria-label={t('media.use')}
          value={use}
          options={USES.map((value) => ({ value, label: t(`media.use.${value}`) }))}
          onChange={(next) => setUse(next === 'unused' ? 'unused' : 'all')}
        />
        <Select
          aria-label={t('list.sortBy')}
          value={sort}
          options={(Object.keys(SORTS) as Sort[]).map((value) => ({
            value,
            label: t(`media.sort.${value}`),
          }))}
          onChange={(next) => setSort(next && next in SORTS ? (next as Sort) : 'newest')}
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
      {unused.error ? <Banner tone="danger">{unused.error.message}</Banner> : null}
      {mayDelete && rows.length ? (
        <SelectionBar label={t('media.selection')} count={chosen} total={rows.length} onAll={selection.all}>
          <Button size="sm" icon={icons.Trash} onClick={() => setConfirming(true)}>
            {t('media.delete')}
          </Button>
          <Button size="sm" variant="quiet" onClick={selection.clear}>
            {t('select.clear')}
          </Button>
        </SelectionBar>
      ) : null}
      {rows.length ? (
        <ul
          className={cx('vs-media', chosen > 0 && 'vs-media-choosing')}
          aria-label={t('shell.media')}
          aria-busy={loading || undefined}
        >
          {rows.map((row) => {
            const name = String(row.filename ?? row._id)
            const on = selection.has(row._id)
            return (
              <li key={row._id} className={cx(on && 'vs-media-chosen')}>
                <a href={`#/doc/${row._id}`} className="vs-media-card">
                  <AssetThumb asset={row} full />
                  <span className="vs-media-name">{name}</span>
                  <span className="vs-media-meta">
                    {[
                      formatSize(row.size, strings),
                      row.width && row.height ? `${String(row.width)} × ${String(row.height)}` : '',
                      use === 'unused' ? t('media.notUsed') : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </a>
                {mayDelete ? (
                  <span className="vs-media-check">
                    <Checkbox
                      checked={on}
                      onChange={(next) => selection.toggle(row._id, next)}
                      label={<span className="vs-visually-hidden">{t('select.one', { name })}</span>}
                    />
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : loading ? null : (
        <EmptyState
          icon={icons.Image}
          title={
            filtered
              ? use === 'unused' && !search.trim() && kind === 'all'
                ? t('media.allUsed')
                : t('media.nothingMatches')
              : t('media.empty')
          }
          {...(assets && !filtered
            ? {
                action: (
                  <UploadButton multiple busy={upload.busy} onFiles={(files) => void upload.run(files)} />
                ),
              }
            : {})}
        >
          {filtered
            ? use === 'unused' && !search.trim() && kind === 'all'
              ? t('media.allUsed.hint')
              : t('media.nothingMatches.hint')
            : t('media.empty.hint')}
        </EmptyState>
      )}
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !deleting) setConfirming(false)
        }}
        size="sm"
        title={t('media.confirmDelete', { count: chosen })}
        description={t('media.confirmDelete.help')}
        actions={
          <>
            <Button onClick={() => setConfirming(false)} disabled={deleting}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" busy={deleting} onClick={() => void remove()}>
              {t('media.delete')}
            </Button>
          </>
        }
      />
    </section>
  )
}
