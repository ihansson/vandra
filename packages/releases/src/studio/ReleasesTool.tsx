/**
 * The "Releases" screen on the rail. At `#/tool/releases` it lists the
 * current releases, soonest to publish first, with the published and
 * archived ones behind a button, and starts a new one. At
 * `#/tool/releases/<id>` it shows one release: its documents and what
 * publishing does to each, and previewing, publishing, scheduling, editing
 * and archiving it. Publishing first checks every document and says what is
 * not ready.
 */
import type { SchemaManifest } from '@vandracms/core'
import {
  Badge,
  Banner,
  Button,
  ButtonLink,
  DataTable,
  DateInput,
  Dialog,
  EmptyState,
  Field,
  icons,
  Stack,
  TextArea,
  TextInput,
  type Tone,
  useToast,
} from '@vandracms/ui'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type { ReleaseState } from '../schema.js'
import {
  change,
  fromLocalInput,
  getRelease,
  isOpen,
  listReleases,
  type PreviewLink,
  problemOf,
  type ReleaseCheck,
  type ReleaseDetail,
  type ReleaseInfo,
  type ReleasesApi,
  type ReleasesToolProps,
  titleOf,
  toLocalInput,
  tomorrowMorning,
  typeLabel,
} from './api.js'
import { ReleaseIcon } from './icon.js'
import { formatWhen, timeZone, useReleasesStrings } from './strings.js'
import { STYLE } from './style.js'

const TONE: Record<ReleaseState, Tone> = {
  open: 'neutral',
  scheduled: 'info',
  published: 'ok',
  archived: 'neutral',
}

export function ReleasesTool(props: ReleasesToolProps) {
  const id = decodeURIComponent(props.route.replace(/^\/+|\/+$/g, ''))
  return (
    <div className="vrel">
      <style>{STYLE}</style>
      {id ? <ReleaseScreen {...props} id={id} /> : <ReleaseList {...props} />}
    </div>
  )
}

function StateBadge({ state }: { state: ReleaseState }) {
  const { say } = useReleasesStrings()
  return (
    <Badge tone={TONE[state]} data-state={state}>
      {say(`releases.state.${state}`)}
    </Badge>
  )
}

// --- The list ---------------------------------------------------------------

function ReleaseList({ api, navigateTool }: ReleasesToolProps) {
  const { say, strings } = useReleasesStrings()
  const [releases, setReleases] = useState<ReleaseInfo[]>()
  const [problem, setProblem] = useState<string>()
  const [past, setPast] = useState(false)
  const [creating, setCreating] = useState(false)
  const [mayEdit, setMayEdit] = useState(false)

  useEffect(() => {
    let live = true
    Promise.all([listReleases(api), api['system.permissions']({})]).then(
      ([found, permissions]) => {
        if (!live) return
        setReleases(found)
        setMayEdit(permissions.permissions.includes('documents.patch'))
      },
      (error) => live && setProblem(problemOf(error)),
    )
    return () => {
      live = false
    }
  }, [api])

  const table = (rows: ReleaseInfo[], label: string) => (
    <section aria-label={label}>
      <Stack gap={2}>
        <h2>{label}</h2>
        <DataTable
          rows={rows}
          rowKey={(release) => release.id}
          rowProps={(release) => ({ 'data-release': release.id })}
          columns={[
            {
              key: 'title',
              header: say('releases.column.title'),
              rowHeader: true,
              cell: (release) => (
                <button
                  type="button"
                  className="vrel-link"
                  onClick={() => navigateTool(encodeURIComponent(release.id))}
                >
                  {release.title}
                </button>
              ),
            },
            {
              key: 'state',
              header: say('releases.column.state'),
              cell: (release) => <StateBadge state={release.state} />,
            },
            {
              key: 'documents',
              header: say('releases.column.documents'),
              cell: (release) =>
                say('releases.count', { count: release.documents.length + (release.hidden ?? 0) }),
            },
            {
              key: 'when',
              header: say('releases.column.when'),
              cell: (release) => {
                const at = release.publishAt ?? release.publishedAt
                return at ? (
                  <time dateTime={at}>{formatWhen(at, strings)}</time>
                ) : (
                  <span className="vrel-muted">{say('releases.notScheduled')}</span>
                )
              },
            },
          ]}
        />
      </Stack>
    </section>
  )

  const current = releases?.filter(isOpen) ?? []
  const done = releases?.filter((release) => !isOpen(release)) ?? []
  return (
    <Stack gap={5} data-testid="releases-tool">
      <div className="vrel-head">
        <Stack gap={1}>
          <h1>{say('releases.tool')}</h1>
          <p className="vrel-muted">{say('releases.tool.intro')}</p>
        </Stack>
        {mayEdit ? (
          <Button icon={icons.Plus} onClick={() => setCreating(true)}>
            {say('releases.new')}
          </Button>
        ) : null}
      </div>
      {problem ? (
        <Banner tone="danger" title={say('releases.readFailed')}>
          {problem}
        </Banner>
      ) : null}
      {!releases ? (
        problem ? null : (
          <p className="vrel-muted">{say('releases.reading')}</p>
        )
      ) : releases.length === 0 ? (
        <EmptyState title={say('releases.empty')} icon={ReleaseIcon}>
          {say('releases.empty.hint')}
        </EmptyState>
      ) : (
        <>
          {current.length ? table(current, say('releases.current')) : null}
          {done.length ? (
            past ? (
              <>
                {table(done, say('releases.past'))}
                <div>
                  <Button variant="quiet" size="sm" onClick={() => setPast(false)}>
                    {say('releases.hidePast')}
                  </Button>
                </div>
              </>
            ) : (
              <div>
                <Button variant="quiet" size="sm" onClick={() => setPast(true)}>
                  {say('releases.showPast', { count: done.length })}
                </Button>
              </div>
            )
          ) : null}
        </>
      )}
      {creating ? (
        <DetailsDialog
          api={api}
          onClose={() => setCreating(false)}
          onSaved={(release) => navigateTool(encodeURIComponent(release.id))}
        />
      ) : null}
    </Stack>
  )
}

// --- One release ------------------------------------------------------------

type Titles = Record<string, string>

type Open = 'publish' | 'schedule' | 'preview' | 'edit' | 'archive' | undefined

function ReleaseScreen({ api, manifest, navigate, navigateTool, id }: ReleasesToolProps & { id: string }) {
  const { say, strings } = useReleasesStrings()
  const toast = useToast()
  const [detail, setDetail] = useState<ReleaseDetail>()
  const [titles, setTitles] = useState<Titles>({})
  const [problem, setProblem] = useState<string>()
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState<string>()
  const [dialog, setDialog] = useState<Open>()

  const load = useCallback(async () => {
    try {
      const found = await getRelease(api, id)
      setDetail(found)
      setTitles(
        await loadTitles(
          api,
          manifest,
          found.documents.map((doc) => doc.id),
        ),
      )
    } catch (error) {
      if ((error as { code?: string }).code === 'not_found') setMissing(true)
      else setProblem(problemOf(error))
    }
  }, [api, manifest, id])

  useEffect(() => {
    void load()
  }, [load])

  const back = (
    <button type="button" className="vrel-back" onClick={() => navigateTool('')}>
      <icons.ArrowLeft size={12} />
      {say('releases.back')}
    </button>
  )
  if (missing)
    return (
      <Stack gap={4}>
        {back}
        <EmptyState title={say('releases.notFound')} icon={ReleaseIcon} />
      </Stack>
    )
  if (!detail)
    return (
      <Stack gap={4}>
        {back}
        {problem ? (
          <Banner tone="danger" title={say('releases.readFailed')}>
            {problem}
          </Banner>
        ) : (
          <p className="vrel-muted">{say('releases.reading')}</p>
        )}
      </Stack>
    )

  const { release, may } = detail
  const titleFor = (doc: string) => titles[doc] ?? doc
  const done = async (message?: string) => {
    setDialog(undefined)
    if (message) toast({ title: message, tone: 'ok' })
    await load()
  }
  const takeOut = async (doc: string) => {
    setBusy(doc)
    setProblem(undefined)
    try {
      await change(api, 'remove', { id: release.id, documents: [doc] })
      toast({ title: say('releases.removed', { title: release.title }), tone: 'ok' })
      await load()
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(undefined)
    }
  }
  const unschedule = async () => {
    setBusy('unschedule')
    setProblem(undefined)
    try {
      await change(api, 'unschedule', { id: release.id })
      await done(say('releases.unscheduled'))
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(undefined)
    }
  }

  const meta: string[] = [say('releases.by', { name: release.createdBy.name ?? release.createdBy.id })]
  if (release.publishAt)
    meta.push(say('releases.publishesAt', { when: formatWhen(release.publishAt, strings) }))
  if (release.publishedAt)
    meta.push(
      say('releases.publishedBy', {
        when: formatWhen(release.publishedAt, strings),
        name: release.publishedBy?.name ?? release.publishedBy?.id ?? '',
      }),
    )
  if (release.archivedAt)
    meta.push(say('releases.archivedAt', { when: formatWhen(release.archivedAt, strings) }))
  const open = release.state === 'open' || release.state === 'scheduled'

  return (
    <Stack gap={5} data-testid="release-screen" data-release={release.id}>
      {back}
      <div className="vrel-head">
        <Stack gap={1}>
          <div className="vrel-title">
            <h1>{release.title}</h1>
            <StateBadge state={release.state} />
          </div>
          {release.description ? <p>{release.description}</p> : null}
          <p className="vrel-muted">{meta.join(' · ')}</p>
        </Stack>
        <div className="vrel-actions">
          {may.preview ? (
            <Button icon={icons.Eye} onClick={() => setDialog('preview')}>
              {say('releases.preview')}
            </Button>
          ) : null}
          {open && may.edit ? (
            <Button onClick={() => setDialog('edit')}>{say('releases.edit')}</Button>
          ) : null}
          {may.schedule ? (
            <Button icon={icons.Calendar} onClick={() => setDialog('schedule')}>
              {release.publishAt ? say('releases.reschedule') : say('releases.schedule')}
            </Button>
          ) : null}
          {open && release.publishAt && may.publish ? (
            <Button busy={busy === 'unschedule'} onClick={() => void unschedule()}>
              {say('releases.unschedule')}
            </Button>
          ) : null}
          {may.archive ? (
            <Button variant="quiet" onClick={() => setDialog('archive')}>
              {say('releases.archive')}
            </Button>
          ) : null}
          {may.publish ? (
            <Button variant="primary" onClick={() => setDialog('publish')}>
              {say('releases.publish')}
            </Button>
          ) : null}
        </div>
      </div>

      {problem ? <Banner tone="danger">{problem}</Banner> : null}
      {detail.schedule?.status === 'failed' ? (
        <Banner tone="danger" title={say('releases.schedule.failed')} data-testid="release-schedule-failed">
          {detail.schedule.lastError}
        </Banner>
      ) : null}
      {open && release.lastError ? (
        <Banner tone="danger" title={say('releases.lastError')} data-testid="release-last-error">
          <Stack gap={1}>
            <span>{release.lastError}</span>
            {release.applied?.length ? (
              <span>
                {say('releases.applied', {
                  count: release.applied.length,
                  list: strings.list(release.applied.map(titleFor)),
                })}
              </span>
            ) : null}
          </Stack>
        </Banner>
      ) : null}
      {release.hidden ? (
        <Banner tone="warn">{say('releases.hidden', { count: release.hidden })}</Banner>
      ) : null}

      <section aria-label={say('releases.documents')}>
        <Stack gap={2}>
          <h2>{say('releases.documents')}</h2>
          {detail.documents.length === 0 ? (
            <EmptyState title={say('releases.documents.empty')} icon={icons.Document}>
              {open ? say('releases.documents.empty.hint') : null}
            </EmptyState>
          ) : (
            <DataTable
              rows={detail.documents}
              rowKey={(doc) => doc.id}
              rowProps={(doc) => ({ 'data-document': doc.id })}
              columns={[
                {
                  key: 'title',
                  header: say('releases.column.document'),
                  rowHeader: true,
                  cell: (doc) => (
                    <button
                      type="button"
                      className="vrel-link"
                      onClick={() => navigate(`/doc/${encodeURIComponent(doc.id)}`)}
                    >
                      {titleFor(doc.id)}
                    </button>
                  ),
                },
                {
                  key: 'type',
                  header: say('releases.column.type'),
                  cell: (doc) => typeLabel(manifest, doc.type),
                },
                {
                  key: 'change',
                  header: say('releases.column.change'),
                  cell: (doc) => (
                    <Badge tone={doc.change === 'unchanged' ? 'neutral' : 'info'} data-change={doc.change}>
                      {say(`releases.change.${doc.change}`)}
                    </Badge>
                  ),
                },
                ...(open && may.edit
                  ? [
                      {
                        key: 'actions',
                        header: <span className="vs-visually-hidden">{say('releases.column.actions')}</span>,
                        cell: (doc: ReleaseDetail['documents'][number]) => (
                          <Button
                            size="sm"
                            variant="quiet"
                            busy={busy === doc.id}
                            aria-label={say('releases.removeNamed', { title: titleFor(doc.id) })}
                            onClick={() => void takeOut(doc.id)}
                          >
                            {say('releases.remove')}
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </Stack>
      </section>

      {dialog === 'publish' ? (
        <PublishDialog
          api={api}
          release={release}
          manifest={manifest}
          titleFor={titleFor}
          navigate={navigate}
          onClose={() => setDialog(undefined)}
          onDone={(message) => void done(message)}
          onChanged={() => void load()}
        />
      ) : null}
      {dialog === 'schedule' ? (
        <ScheduleDialog
          api={api}
          release={release}
          onClose={() => setDialog(undefined)}
          onDone={(message) => void done(message)}
        />
      ) : null}
      {dialog === 'preview' ? (
        <PreviewDialog api={api} release={release} titleFor={titleFor} onClose={() => setDialog(undefined)} />
      ) : null}
      {dialog === 'edit' ? (
        <DetailsDialog
          api={api}
          release={release}
          onClose={() => setDialog(undefined)}
          onSaved={() => void done(say('releases.saved'))}
        />
      ) : null}
      {dialog === 'archive' ? (
        <ArchiveDialog
          api={api}
          release={release}
          onClose={() => setDialog(undefined)}
          onDone={(message) => void done(message)}
        />
      ) : null}
    </Stack>
  )
}

async function loadTitles(api: ReleasesApi, manifest: SchemaManifest, ids: string[]): Promise<Titles> {
  const titles: Titles = {}
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        const { document } = await api['documents.get']({ id, perspective: 'draft' })
        const title = document ? titleOf(manifest, document as Record<string, unknown>) : undefined
        if (title) titles[id] = title
      } catch {}
    }),
  )
  return titles
}

// --- Dialogs ----------------------------------------------------------------

interface DialogBase {
  api: ReleasesApi
  release: ReleaseInfo
  onClose(): void
}

function Problem({ problem }: { problem: string | undefined }) {
  return problem ? <Banner tone="danger">{problem}</Banner> : null
}

/** Publishing checks every document first and says what is not ready, with a way to each problem. */
function PublishDialog({
  api,
  release,
  manifest,
  titleFor: knownTitle,
  navigate,
  onClose,
  onDone,
  onChanged,
}: DialogBase & {
  manifest: SchemaManifest
  titleFor(id: string): string
  navigate(route: string): void
  onDone(message: string): void
  onChanged(): void
}) {
  const { say } = useReleasesStrings()
  const [check, setCheck] = useState<ReleaseCheck>()
  // Documents outside the release that the check names need titles of their own.
  const [outside, setOutside] = useState<Titles>({})
  const titleFor = (id: string) => outside[id] ?? knownTitle(id)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [round, setRound] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again after the release changed
  useEffect(() => {
    let live = true
    setCheck(undefined)
    change<ReleaseCheck>(api, 'check', { id: release.id }).then(
      async (found) => {
        if (!live) return
        setCheck(found)
        const others = [...found.publishWith, ...found.problems.map((one) => one.id)].filter(
          (id) => !release.documents.includes(id),
        )
        if (others.length) {
          const titles = await loadTitles(api, manifest, others)
          if (live) setOutside(titles)
        }
      },
      (error) => live && setProblem(problemOf(error)),
    )
    return () => {
      live = false
    }
  }, [api, release.id, round])

  const publish = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      await change(api, 'publish', { id: release.id })
      onDone(say('releases.publish.done', { title: release.title }))
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
      onChanged()
    }
  }
  const addMissing = async () => {
    if (!check) return
    setBusy(true)
    setProblem(undefined)
    try {
      await change(api, 'add', { id: release.id, documents: check.publishWith })
      onChanged()
      setRound((n) => n + 1)
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(false)
    }
  }
  const open = (id: string) => {
    onClose()
    navigate(`/doc/${encodeURIComponent(id)}`)
  }

  let body: ReactNode
  if (!check) body = problem ? null : <p className="vrel-muted">{say('releases.publish.checking')}</p>
  else if (check.ready)
    body = (
      <Stack gap={2}>
        <p>{say('releases.publish.body', { count: release.documents.length })}</p>
        <ul className="vrel-list">
          {release.documents.map((id) => (
            <li key={id}>{titleFor(id)}</li>
          ))}
        </ul>
      </Stack>
    )
  else
    body = (
      <Banner tone="warn" title={say('releases.notReady.title')} data-testid="release-not-ready">
        <Stack gap={2}>
          {check.problems.length ? (
            <>
              <span>{say('releases.notReady.problems')}</span>
              <ul className="vrel-list">
                {check.problems.map((one) => (
                  <li key={`${one.id} ${JSON.stringify(one.path ?? [])} ${one.message}`}>
                    <button type="button" className="vrel-link" onClick={() => open(one.id)}>
                      {titleFor(one.id)}
                    </button>
                    {`: ${one.message}`}
                  </li>
                ))}
              </ul>
            </>
          ) : check.publishWith.length ? null : (
            <span>{check.problem}</span>
          )}
          {check.publishWith.length ? (
            <>
              <span>{say('releases.notReady.publishWith', { count: check.publishWith.length })}</span>
              <ul className="vrel-list">
                {check.publishWith.map((id) => (
                  <li key={id}>
                    <button type="button" className="vrel-link" onClick={() => open(id)}>
                      {titleFor(id)}
                    </button>
                  </li>
                ))}
              </ul>
              <div>
                <Button size="sm" busy={busy} onClick={() => void addMissing()}>
                  {say('releases.notReady.add', { count: check.publishWith.length })}
                </Button>
              </div>
            </>
          ) : null}
        </Stack>
      </Banner>
    )

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={say('releases.publish.title')}
      size="md"
      actions={
        <>
          <Button onClick={onClose}>{say('releases.cancel')}</Button>
          <Button variant="primary" busy={busy} disabled={!check?.ready} onClick={() => void publish()}>
            {say('releases.publish.confirm')}
          </Button>
        </>
      }
    >
      <Stack gap={3} className="vrel" data-testid="release-publish-dialog">
        {body}
        <Problem problem={problem} />
      </Stack>
    </Dialog>
  )
}

function ScheduleDialog({ api, release, onClose, onDone }: DialogBase & { onDone(message: string): void }) {
  const { say, strings } = useReleasesStrings()
  const [when, setWhen] = useState(() =>
    release.publishAt ? toLocalInput(release.publishAt) : tomorrowMorning(),
  )
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  const save = async () => {
    const at = fromLocalInput(when)
    if (!at) {
      setProblem(say('releases.schedule.pickTime'))
      return
    }
    setBusy(true)
    setProblem(undefined)
    try {
      const { release: next } = await change(api, 'schedule', { id: release.id, at })
      onDone(say('releases.scheduled', { when: formatWhen(next.publishAt ?? at, strings) }))
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={say('releases.schedule.title')}
      size="sm"
      actions={
        <>
          <Button onClick={onClose}>{say('releases.cancel')}</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            {say('releases.schedule.save')}
          </Button>
        </>
      }
    >
      <Stack gap={4} className="vrel" data-testid="release-schedule-dialog">
        <Field
          label={say('releases.schedule.when')}
          help={say('releases.schedule.help', { zone: timeZone() })}
        >
          <DateInput time value={when} onChange={setWhen} />
        </Field>
        <p className="vrel-muted">{say('releases.schedule.note')}</p>
        <Problem problem={problem} />
      </Stack>
    </Dialog>
  )
}

function PreviewDialog({ api, release, titleFor, onClose }: DialogBase & { titleFor(id: string): string }) {
  const { say, strings } = useReleasesStrings()
  const toast = useToast()
  const [link, setLink] = useState<PreviewLink>()
  const [problem, setProblem] = useState<string>()

  useEffect(() => {
    let live = true
    change<PreviewLink>(api, 'preview', { id: release.id }).then(
      (found) => live && setLink(found),
      (error) => live && setProblem(problemOf(error)),
    )
    return () => {
      live = false
    }
  }, [api, release.id])

  const href = link ? new URL(link.url, location.href).href : undefined
  const copy = async () => {
    if (!href) return
    try {
      await navigator.clipboard.writeText(href)
      toast({ title: say('releases.preview.copied'), tone: 'ok' })
    } catch (error) {
      setProblem(problemOf(error))
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={say('releases.preview.title')}
      size="md"
      actions={
        <>
          <Button onClick={onClose}>{say('releases.close')}</Button>
          <Button icon={icons.Copy} disabled={!href} onClick={() => void copy()}>
            {say('releases.preview.copy')}
          </Button>
          {href ? (
            <ButtonLink
              variant="primary"
              icon={icons.External}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {say('releases.preview.open')}
            </ButtonLink>
          ) : null}
        </>
      }
    >
      <Stack gap={3} className="vrel" data-testid="release-preview-dialog">
        {link ? (
          <>
            <p>{say('releases.preview.body', { title: titleFor(link.document) })}</p>
            {link.expiresAt ? (
              <p className="vrel-muted">
                {say('releases.preview.expires', { when: formatWhen(link.expiresAt, strings) })}
              </p>
            ) : null}
          </>
        ) : problem ? null : (
          <p className="vrel-muted">{say('releases.reading')}</p>
        )}
        <Problem problem={problem} />
      </Stack>
    </Dialog>
  )
}

/** A new release's title and description, or an open one's. */
function DetailsDialog({
  api,
  release,
  onClose,
  onSaved,
}: Omit<DialogBase, 'release'> & { release?: ReleaseInfo; onSaved(release: ReleaseInfo): void }) {
  const { say } = useReleasesStrings()
  const [title, setTitle] = useState(release?.title ?? '')
  const [description, setDescription] = useState(release?.description ?? '')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  const save = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      const { release: saved } = release
        ? await change(api, 'update', { id: release.id, title, description })
        : await change(api, 'create', { title, ...(description.trim() ? { description } : {}) })
      onSaved(saved)
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={release ? say('releases.edit.title') : say('releases.new')}
      size="sm"
      actions={
        <>
          <Button onClick={onClose}>{say('releases.cancel')}</Button>
          <Button variant="primary" busy={busy} disabled={!title.trim()} onClick={() => void save()}>
            {release ? say('releases.save') : say('releases.create')}
          </Button>
        </>
      }
    >
      <Stack gap={4} className="vrel" data-testid="release-details-dialog">
        <Field label={say('releases.field.title')} required>
          <TextInput
            value={title}
            required
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label={say('releases.field.description')} help={say('releases.field.description.help')}>
          <TextArea
            value={description}
            maxLength={2000}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <Problem problem={problem} />
      </Stack>
    </Dialog>
  )
}

function ArchiveDialog({ api, release, onClose, onDone }: DialogBase & { onDone(message: string): void }) {
  const { say } = useReleasesStrings()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const archive = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      await change(api, 'archive', { id: release.id })
      onDone(say('releases.archived', { title: release.title }))
    } catch (error) {
      setProblem(problemOf(error))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={say('releases.archive.title')}
      size="sm"
      actions={
        <>
          <Button onClick={onClose}>{say('releases.cancel')}</Button>
          <Button variant="danger" busy={busy} onClick={() => void archive()}>
            {say('releases.archive.confirm')}
          </Button>
        </>
      }
    >
      <Stack gap={3} className="vrel" data-testid="release-archive-dialog">
        <p>{isOpen(release) ? say('releases.archive.open') : say('releases.archive.published')}</p>
        <Problem problem={problem} />
      </Stack>
    </Dialog>
  )
}
