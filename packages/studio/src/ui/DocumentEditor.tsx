/** One document: its generated form, its save state, and the draft and publish controls. */
import type {
  FieldManifest,
  Path,
  StegaSource,
  StudioFieldGroup,
  TypeManifest,
  ValidationIssue,
} from '@vandra/core'
import {
  Badge,
  Banner,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  icons,
  ListRow,
  Menu,
  Skeleton,
  Tabs,
  useToast,
  VisuallyHidden,
} from '@vandra/ui'
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { type StudioError, toStudioError } from '../adapter.js'
import { diffDocuments } from '../history.js'
import {
  ASSET_TYPE,
  documentTitle,
  findType,
  humanize,
  type IssueIndex,
  indexIssues,
  issuesUnder,
  typeLabel,
} from '../model.js'
import { useDocumentViews } from '../plugins.js'
import { DocumentSession, type SessionState } from '../session.js'
import {
  type DocumentAction,
  type DocumentHeaderState,
  type DocumentViewItem,
  type FormSection,
  Slot,
  type StudioSlotProps,
} from '../slots.js'
import { useCommands } from './commands.js'
import { formatTime, PendingContext, useLoad, useStudio } from './context.js'
import { FieldSet } from './fields.js'
import { Compare, ConflictScreen, HistoryView } from './history.js'
import { type BuiltinView, docRoute, fieldRoute } from './navigation.js'
import { PreviewPane, UsedByView, usePreviewLink, useUsedBy } from './panels.js'
import { AssetThumb, formatSize } from './pickers.js'
import { PluginBoundary } from './plugin-screens.js'
import { useShell } from './shell-context.js'

/** Set by upload, not by hand. */
const ASSET_FIXED = ['filename', 'mimeType', 'size', 'hash', 'width', 'height', 'lqip']

export interface DocumentEditorProps {
  id?: string
  create?: { type: string; locale?: string }
  onCreated?(id: string): void
  /** The view to show: `edit`, `history`, `used-by`, `problems` or `view/<name>`. Defaults to `edit`. */
  view?: string
  /** A field to scroll to and focus once the document is shown, as a preview page's click to edit asks. */
  field?: Path
}

type Doc = Record<string, unknown> & { _id: string; _type: string }

function issueLabel(issue: ValidationIssue): string {
  const where = issue.path
    .map((segment) => (typeof segment === 'object' ? '' : humanize(String(segment))))
    .filter(Boolean)
    .join(' › ')
  return where ? `${where}: ${issue.message}` : issue.message
}

interface ActionFailure {
  error: StudioError
  retry?: { label: string; run(): Promise<void> }
  /** For a publish over a changed published copy: the two versions. */
  compare?: { published: Record<string, unknown>; draft: Record<string, unknown> }
}

export function DocumentEditor({ id, create, onCreated, view = 'edit', field }: DocumentEditorProps) {
  const studio = useStudio()
  const { api, manifest, capabilities, bump } = studio
  const [session] = useState(
    () =>
      new DocumentSession({
        api,
        drafts: capabilities.drafts,
        onWrite: bump,
        ...(id !== undefined ? { id } : {}),
        ...(create ? { create } : {}),
        ...(onCreated ? { onCreated } : {}),
      }),
  )
  const state = useSyncExternalStore(session.subscribe, session.getState)

  // Someone signed in again after the sign-in ran out: send what was kept.
  const { signIn } = studio
  const signedInEpoch = useSyncExternalStore(signIn.subscribe, () => signIn.getState().epoch)
  useEffect(() => {
    if (signedInEpoch === 0) return
    // Changes kept from before someone else signed in are not theirs to save without being asked.
    if (signIn.getState().previous !== undefined && session.signedOut && session.dirty) return
    void session.resume()
  }, [session, signIn, signedInEpoch])

  useEffect(() => {
    void session.load()
    return () => session.dispose()
  }, [session])

  // Content changed elsewhere, such as another tab or an agent. Take it when nothing here is unsaved.
  const { adapter } = studio
  useEffect(() => {
    const refresh = () => void session.refresh()
    // Without change notifications, coming back to the window is the moment to look again.
    if (!adapter.watch) {
      window.addEventListener('focus', refresh)
      return () => window.removeEventListener('focus', refresh)
    }
    return adapter.watch(refresh)
  }, [adapter, session])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (session.dirty) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [session])

  // History may have restored a version: read it again on the way back to Edit.
  const lastView = useRef(view)
  useEffect(() => {
    if (lastView.current !== view && view === 'edit') void session.refresh()
    lastView.current = view
  }, [session, view])

  // A new document starts at its first field, so the New button (or command) leads somewhere.
  const startedNew = useRef(false)
  useEffect(() => {
    if (startedNew.current || !state.isNew || state.status !== 'ready') return
    startedNew.current = true
    if (document.activeElement?.closest('.vs-form')) return
    window.requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          '.vs-document-region .vs-form :is(input:not([type="hidden"]), textarea, [contenteditable="true"], [role="combobox"])',
        )
        ?.focus(),
    )
  }, [state.isNew, state.status])

  const doc = state.doc
  // Tell the shell what is open, so the list beside it is this document's type.
  const { opened } = useShell()
  const openedTitle = doc
    ? doc._type === ASSET_TYPE
      ? String(doc.filename ?? 'Asset')
      : documentTitle(manifest, doc)
    : undefined
  const openedId = state.isNew ? undefined : doc?._id
  const openedType = doc?._type
  useEffect(() => {
    if (openedId && openedType) opened({ id: openedId, type: openedType, title: openedTitle ?? openedId })
  }, [opened, openedId, openedType, openedTitle])

  if (state.status === 'loading') return <LoadingDocument />
  if (state.status === 'missing')
    return (
      <EmptyState title="Nothing here" icon={icons.Document}>
        There is no document with this id, or you cannot read it.
      </EmptyState>
    )
  if (state.status === 'error' || !doc)
    return (
      <div className="vs-region-note">
        <Banner tone="danger" title="The document could not be loaded">
          {state.error?.message}
        </Banner>
      </div>
    )
  const type = findType(manifest, doc._type)
  if (!type)
    return (
      <div className="vs-region-note">
        <Banner tone="danger">The schema has no type named “{doc._type}”.</Banner>
      </div>
    )
  return (
    <LoadedDocument
      session={session}
      state={state}
      doc={doc}
      type={type}
      view={view}
      {...(field ? { field } : {})}
    />
  )
}

function LoadedDocument({
  session,
  state,
  doc,
  type,
  view,
  field,
}: {
  session: DocumentSession
  state: SessionState
  doc: Doc
  type: TypeManifest
  view: string
  field?: Path
}) {
  const studio = useStudio()
  const shell = useShell()
  const { api, manifest, capabilities, bump, navigate, signIn } = studio
  const signedInEpoch = useSyncExternalStore(signIn.subscribe, () => signIn.getState().epoch)
  const signedInAs = useSyncExternalStore(signIn.subscribe, () => signIn.getState().actor)
  const signedInBefore = useSyncExternalStore(signIn.subscribe, () => signIn.getState().previous)
  const [askedEpoch, setAskedEpoch] = useState(0)
  // Someone else signed in while changes were waiting: ask before saving them under the new name.
  const keptFromAnother =
    signedInBefore !== undefined && session.signedOut && session.dirty && askedEpoch !== signedInEpoch
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionFailure>()
  const [confirming, setConfirming] = useState<Confirmation>()
  const toast = useToast()
  const [previewing, setPreviewing] = useState(readPreviewOpen)
  const preview = usePreviewLink(
    state.isNew ? undefined : session.documentId,
    doc._type,
    state.save === 'saved' ? state.doc?._rev : undefined,
    previewing,
  )
  const togglePreview = (open: boolean) => {
    setPreviewing(open)
    writePreviewOpen(open)
  }
  const issues = useMemo(() => indexIssues(state.issues), [state.issues])
  const pluginViews = useDocumentViews(type.name)
  const pluginView = view.startsWith('view/')
    ? pluginViews.find((entry) => `view/${entry.key}` === view)
    : undefined
  // A plugin view gets the published version beside the draft.
  const published = useLoad(
    async () =>
      pluginView && !state.isNew
        ? ((await api['documents.get']({ id: doc._id, perspective: 'published' })).document as Doc | null)
        : null,
    [pluginView?.key, doc._id, doc._rev, state.isNew],
  )
  const usedBy = useUsedBy(state.isNew ? undefined : doc._id)

  const isAsset = type.name === ASSET_TYPE
  const fields: Record<string, FieldManifest> = { ...type.fields }
  if (isAsset) for (const name of ASSET_FIXED) delete fields[name]

  /** Run a lifecycle operation after saving, then read the document again. `done` is the toast it ends with. */
  const act = async (run: () => Promise<unknown>, after?: () => void, done?: string) => {
    setBusy(true)
    setFailure(undefined)
    try {
      await session.flush()
      const current = session.getState()
      if (current.save === 'failed') return
      await run()
      bump()
      if (after) after()
      else await session.reload()
      if (done) toast({ title: done, tone: 'ok' })
    } catch (error) {
      const failed = toStudioError(error)
      const details = failed.details ?? {}
      const documentId = session.documentId as string
      let retry: ActionFailure['retry']
      let compare: ActionFailure['compare']
      if (Array.isArray(details.publishWith) && details.publishWith.length > 0) {
        const others = details.publishWith as string[]
        retry = {
          label: `Publish together with ${others.length} linked ${others.length === 1 ? 'document' : 'documents'}`,
          run: () =>
            act(
              () => api['documents.publish']({ documents: [documentId, ...others].map((id) => ({ id })) }),
              undefined,
              `Published with ${others.length} linked ${others.length === 1 ? 'document' : 'documents'}`,
            ),
        }
      } else if (failed.code === 'conflict' && details.reason === 'base_changed') {
        retry = {
          label: 'Publish this version anyway',
          run: () =>
            act(
              () => api['documents.publish']({ documents: [{ id: documentId }], force: true }),
              undefined,
              'Published',
            ),
        }
        if (typeof details.published === 'object' && typeof details.draft === 'object')
          compare = {
            published: details.published as Record<string, unknown>,
            draft: details.draft as Record<string, unknown>,
          }
      }
      setFailure({ error: failed, ...(retry ? { retry } : {}), ...(compare ? { compare } : {}) })
    } finally {
      setBusy(false)
    }
  }

  const documentId = () => session.documentId as string
  const rev = () => {
    const value = session.revision
    return value !== undefined ? { ifRev: value } : {}
  }
  const publish = () =>
    act(
      () => api['documents.publish']({ documents: [{ id: documentId(), ...rev() }] }),
      undefined,
      'Published',
    )
  const unpublish = () =>
    act(
      () => api['documents.unpublish']({ id: documentId() }),
      undefined,
      'Unpublished. It is a draft again.',
    )
  const discard = () => {
    const gone = !state.hasPublished
    setConfirming({
      title: 'Discard this draft?',
      body: gone
        ? 'This document was never published, so discarding the draft removes it.'
        : 'The changes in this draft are lost. The published version stays as it is.',
      label: 'Discard draft',
      run: () =>
        void act(
          () => api['documents.discardDraft']({ id: documentId(), ...rev() }),
          gone ? () => navigate(`/type/${type.name}`) : undefined,
          'Draft discarded',
        ),
    })
  }
  const remove = () =>
    setConfirming({
      title: 'Delete this document?',
      body: 'Both the draft and the published version are removed.',
      label: 'Delete',
      run: () =>
        void act(
          () => api['documents.delete']({ id: documentId() }),
          () => navigate(isAsset ? '/media' : `/type/${type.name}`),
          `Deleted “${title}”`,
        ),
    })
  const translate = (locale: string) =>
    act(
      async () => {
        const result = await api['documents.createTranslation']({ id: documentId(), locale })
        navigate(`/doc/${result.document._id}`)
      },
      () => {},
    )

  const status = state.isNew
    ? 'New'
    : !capabilities.drafts
      ? 'Live'
      : state.hasDraft
        ? state.hasPublished
          ? 'Published, with unpublished changes'
          : 'Draft'
        : 'Published'
  const saveText =
    state.save === 'saving'
      ? 'Saving…'
      : state.save === 'failed'
        ? 'Not saved'
        : state.save === 'unsaved'
          ? 'Unsaved changes'
          : state.isNew
            ? 'Not created yet'
            : 'Saved'
  const conflict = state.error?.code === 'conflict'
  const conflictDetail = conflict ? session.conflict : undefined
  const otherLocales =
    type.localized && !state.isNew ? manifest.locales.filter((locale) => locale !== doc._locale) : []
  const failureIssues = Array.isArray(failure?.error.details?.issues)
    ? (failure.error.details.issues as Array<ValidationIssue & { id?: string }>)
    : []

  const title = isAsset ? String(doc.filename ?? 'Asset') : documentTitle(manifest, doc)
  const headerStatus: DocumentHeaderState['status'] = state.isNew
    ? 'new'
    : !capabilities.drafts
      ? 'live'
      : state.hasDraft
        ? state.hasPublished
          ? 'changed'
          : 'draft'
        : 'published'

  const actions: DocumentAction[] = []
  if (!capabilities.drafts)
    actions.push({
      id: 'save',
      label: state.isNew ? 'Create' : 'Save',
      primary: true,
      disabled: busy || (state.save === 'saved' && !state.isNew),
      run: () => void session.flush(),
    })
  else
    actions.push({
      id: 'publish',
      label: 'Publish',
      primary: true,
      disabled: busy || conflict || (!state.hasDraft && !state.isNew && state.save === 'saved'),
      run: () => void publish(),
    })
  if (!state.isNew) {
    if (capabilities.drafts && state.hasPublished)
      actions.push({ id: 'unpublish', label: 'Unpublish', disabled: busy, run: () => void unpublish() })
    if (capabilities.drafts && state.hasDraft)
      actions.push({ id: 'discard', label: 'Discard draft', disabled: busy, run: discard })
    for (const locale of otherLocales)
      actions.push({
        id: `translate:${locale}`,
        label: `Translate to ${locale}`,
        disabled: busy,
        run: () => void translate(locale),
      })
    if (!(type.singleton && !type.localized))
      actions.push({ id: 'delete', label: 'Delete', danger: true, disabled: busy, run: remove })
  }

  const views: DocumentViewItem[] = [
    { value: 'edit', label: 'Edit' },
    { value: 'history', label: 'History', hidden: !capabilities.history || state.isNew },
    {
      value: 'used-by',
      label: 'Used by',
      hidden: state.isNew,
      ...(usedBy.data ? { count: usedBy.data.items.length } : {}),
    },
    {
      value: 'problems',
      label: 'Problems',
      count: state.issues.length,
      hidden: state.issues.length === 0 && view !== 'problems',
    },
    ...pluginViews.map((entry) => ({ value: `view/${entry.key}`, label: entry.title, hidden: state.isNew })),
  ]
  const shown = views.find((entry) => entry.value === view && !entry.hidden) ? view : 'edit'
  const choose = (value: string) => {
    if (state.isNew) return
    navigate(
      docRoute(
        documentIdOrNew(),
        value.startsWith('view/') ? { plugin: value.slice(5) } : (value as BuiltinView),
      ),
    )
  }
  const documentIdOrNew = () => session.documentId as string

  // The open document's actions and views, in the command palette.
  const commandKey = JSON.stringify([
    doc._id,
    title,
    actions.map((action) => [action.id, action.disabled]),
    views.map((entry) => [entry.value, entry.hidden]),
    preview !== undefined,
    previewing,
  ])
  useCommands(
    [
      ...actions
        .filter((action) => !action.disabled)
        .map((action) => ({
          id: `action:${action.id}`,
          label: `${action.label}`,
          hint: title,
          group: 'This document',
          run: action.run,
        })),
      ...views
        .filter((entry) => !entry.hidden && entry.value !== shown)
        .map((entry) => ({
          id: `view:${entry.value}`,
          label: `Show ${entry.label.toLowerCase()}`,
          hint: title,
          group: 'This document',
          run: () => choose(entry.value),
        })),
      ...(preview
        ? [
            {
              id: 'preview',
              label: previewing ? 'Close the preview' : 'Open the preview',
              hint: title,
              group: 'This document',
              run: () => togglePreview(!previewing),
            },
          ]
        : []),
    ],
    commandKey,
  )

  // A field asked for in the address, such as by a click on the preview page.
  const fieldKey = field ? JSON.stringify(field) : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: `fieldKey` stands for the field
  useEffect(() => {
    if (field && view === 'edit') focusPath(field)
  }, [fieldKey, view])

  // A click on text in the preview opens its field: here, or in its own document.
  const editFromPreview = (source: StegaSource) => {
    if (source.id === doc._id) {
      if (view !== 'edit') choose('edit')
      focusPath(source.path)
    } else navigate(source.path.length ? fieldRoute(source.id, source.path) : docRoute(source.id))
  }
  const fromPreview = useRef(editFromPreview)
  fromPreview.current = editFromPreview

  // The preview splits the document area while it is on.
  const { setSplit } = shell
  const pane = previewing && preview ? preview : undefined
  const paneKey = pane ? JSON.stringify(pane) : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: `paneKey` stands for the link
  useEffect(() => {
    setSplit(
      pane ? (
        <PreviewPane
          link={pane}
          documentId={doc._id}
          onClose={() => togglePreview(false)}
          onEdit={(source) => fromPreview.current(source)}
        />
      ) : undefined,
    )
  }, [paneKey, setSplit])
  useEffect(() => () => setSplit(undefined), [setSplit])

  const header = (
    <Slot
      name="DocumentHeader"
      Default={DocumentHeader}
      props={{
        document: doc,
        type,
        title,
        state: {
          status: headerStatus,
          statusText: status,
          saveText,
          saveFailed: state.save === 'failed',
        },
        ...(shell.back ? { back: shell.back } : {}),
        actions: (
          <>
            {preview ? (
              <Button
                variant="quiet"
                icon={icons.Split}
                aria-pressed={previewing}
                onClick={() => togglePreview(!previewing)}
              >
                Preview
              </Button>
            ) : null}
            <Slot name="DocumentActions" Default={DocumentActions} props={{ document: doc, type, actions }} />
          </>
        ),
      }}
    />
  )

  let body: ReactNode
  // A conflict takes the document's place until it is settled: nothing saves before then.
  if (conflictDetail)
    body = <ConflictScreen key={conflictDetail.theirs._rev} session={session} conflict={conflictDetail} />
  else if (shown === 'history' && !state.isNew) body = <HistoryView id={doc._id} />
  else if (shown === 'used-by' && !state.isNew) body = <UsedByView found={usedBy} />
  else if (shown === 'problems')
    body = (
      <ProblemsView
        issues={state.issues}
        onPick={(issue) => {
          choose('edit')
          focusField(issue)
        }}
      />
    )
  else if (shown.startsWith('view/')) {
    const View = pluginView?.component
    body =
      pluginView && View ? (
        <PluginBoundary
          key={pluginView.key}
          what={`the "${pluginView.plugin}" plugin's view "${pluginView.title}"`}
        >
          <section className="vs-plugin-view" data-view={pluginView.key}>
            <View
              documentId={doc._id}
              schemaType={type}
              document={doc}
              published={published.data ?? null}
              manifest={manifest}
              capabilities={capabilities}
              api={api}
              navigate={navigate}
            />
          </section>
        </PluginBoundary>
      ) : null
  } else
    body = (
      <>
        {isAsset ? (
          <div className="vs-asset-summary">
            <AssetThumb asset={doc} full />
            <p className="vs-muted">
              {String(doc.mimeType ?? '')} · {formatSize(doc.size)}
              {doc.width && doc.height ? ` · ${String(doc.width)} × ${String(doc.height)}` : ''}
            </p>
          </div>
        ) : null}
        {type.description ? <p className="vs-doc-description">{type.description}</p> : null}
        <PendingContext.Provider value={session}>
          <Slot
            name="Form"
            Default={Form}
            props={{
              document: doc,
              type,
              readOnly: conflict,
              sections: formSections(type, fields, issues).map((section) => ({
                ...section,
                content: (
                  <FieldSet
                    top
                    fields={Object.fromEntries(
                      section.fields.flatMap((name) => (fields[name] ? [[name, fields[name]]] : [])),
                    )}
                    path={[]}
                    value={doc}
                    doc={doc}
                    onChange={(steps) => session.change(steps)}
                    issues={issues}
                    readOnly={conflict}
                    epoch={state.epoch}
                  />
                ),
              })),
            }}
          />
        </PendingContext.Provider>
      </>
    )

  return (
    <article className="vs-editor" data-document={doc._id || 'new'}>
      {header}
      <Slot
        name="DocumentViews"
        Default={DocumentViews}
        props={{ views, current: shown, onChange: choose }}
      />
      <div className="vs-editor-body">
        {!conflictDetail && state.error && state.status === 'ready' ? (
          <Banner
            tone="danger"
            actions={
              keptFromAnother ? (
                <>
                  <Button
                    size="sm"
                    onClick={() => {
                      setAskedEpoch(signedInEpoch)
                      void session.resume()
                    }}
                  >
                    Save as {signedInAs.name ?? signedInAs.id}
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => {
                      setAskedEpoch(signedInEpoch)
                      void session.discardKept()
                    }}
                  >
                    Discard them
                  </Button>
                </>
              ) : session.signedOut ? null : conflict ? (
                <Button size="sm" onClick={() => void session.reload()}>
                  Load their version
                </Button>
              ) : (
                <Button size="sm" onClick={() => void session.flush()}>
                  Try again
                </Button>
              )
            }
          >
            {conflict
              ? 'Someone else changed the same part of this document, so your last changes were not saved.'
              : keptFromAnother
                ? `These unsaved changes were made while ${signedInBefore?.name ?? signedInBefore?.id} was signed in. You are signed in as ${signedInAs.name ?? signedInAs.id}.`
                : session.signedOut
                  ? 'Your sign-in has run out, so your latest changes are not saved yet. They are kept here and saved as soon as you sign in again.'
                  : `Your changes were not saved. ${state.error.message}`}
          </Banner>
        ) : null}

        {failure ? (
          <Banner
            tone="danger"
            actions={
              <>
                {failure.retry ? (
                  <Button size="sm" disabled={busy} onClick={() => void failure.retry?.run()}>
                    {failure.retry.label}
                  </Button>
                ) : null}
                <Button size="sm" variant="quiet" onClick={() => setFailure(undefined)}>
                  Dismiss
                </Button>
              </>
            }
          >
            <p>{failure.error.message}</p>
            {failure.compare ? (
              <Compare
                type={doc._type}
                differences={diffDocuments(failure.compare.published, failure.compare.draft)}
                left={failure.compare.published}
                right={failure.compare.draft}
                leftLabel="Published now"
                rightLabel="Your draft"
              />
            ) : null}
            {failureIssues.length > 0 ? (
              <ul>
                {failureIssues.map((issue) => (
                  <li key={`${issue.id}:${issueLabel(issue)}`}>
                    {issue.id && issue.id !== doc._id ? `${issue.id}: ` : ''}
                    {issueLabel(issue)}
                  </li>
                ))}
              </ul>
            ) : null}
          </Banner>
        ) : null}
        {body}
      </div>
      <Dialog
        open={confirming !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined)
        }}
        size="sm"
        title={confirming?.title ?? ''}
        description={confirming?.body}
        actions={
          <>
            <Button onClick={() => setConfirming(undefined)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                const run = confirming?.run
                setConfirming(undefined)
                run?.()
              }}
            >
              {confirming?.label}
            </Button>
          </>
        }
      />
    </article>
  )
}

/** A question before an action that cannot be undone. */
interface Confirmation {
  title: string
  body: string
  label: string
  run(): void
}

/** The shape of the document's form while it loads. */
function LoadingDocument() {
  return (
    <div className="vs-editor vs-editor-loading" aria-busy="true">
      <VisuallyHidden>Loading the document</VisuallyHidden>
      <div className="vs-doc-head">
        <Skeleton width="6rem" height="0.8em" />
        <Skeleton width="45%" height="1.4em" />
      </div>
      <div className="vs-editor-body">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="vs-skeleton-field">
            <Skeleton width="8rem" height="0.8em" />
            <Skeleton height="var(--vs-control-h)" />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The form's sections: one per `studio.groups` entry, in order, then the
 * fields in no group. A type without groups has one untitled section.
 */
export function formSections(
  type: TypeManifest,
  fields: Record<string, FieldManifest>,
  issues: IssueIndex,
): Array<Omit<FormSection, 'content'>> {
  const groups = (type.studio?.groups ?? []) as StudioFieldGroup[]
  const problems = (names: string[]) => names.reduce((sum, name) => sum + issuesUnder(issues, [name]), 0)
  const grouped = new Set(groups.flatMap((group) => group.fields))
  const rest = Object.keys(fields).filter((name) => !grouped.has(name))
  if (groups.length === 0) return [{ name: 'ungrouped', fields: rest, problems: problems(rest) }]
  const sections: Array<Omit<FormSection, 'content'>> = groups.map((group) => {
    const names = group.fields.filter((name) => name in fields)
    return {
      name: group.name,
      title: group.title ?? humanize(group.name),
      ...(group.description ? { description: group.description } : {}),
      fields: names,
      problems: problems(names),
    }
  })
  if (rest.length)
    sections.push({ name: 'ungrouped', title: 'Other', fields: rest, problems: problems(rest) })
  return sections.filter((section) => section.fields.length > 0)
}

/**
 * The default `Form`: its sections one after another, each under its title,
 * with a row of links to them when there are several.
 */
export function Form({ sections }: StudioSlotProps['Form']) {
  const titled = sections.filter((section) => section.title)
  const id = (name: string) => `vs-section-${name}`
  return (
    <div className="vs-form">
      {titled.length > 1 ? (
        <nav className="vs-form-nav" aria-label="Sections of the form">
          {titled.map((section) => (
            <Button
              key={section.name}
              size="sm"
              variant="quiet"
              onClick={() => {
                const target = document.getElementById(id(section.name))
                target?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                target
                  ?.querySelector<HTMLElement>('input, textarea, button, [contenteditable="true"]')
                  ?.focus({
                    preventScroll: true,
                  })
              }}
            >
              {section.title}
              {section.problems ? (
                <Badge tone="danger" aria-label={`${section.problems} problems`}>
                  {section.problems}
                </Badge>
              ) : null}
            </Button>
          ))}
        </nav>
      ) : null}
      {sections.map((section) =>
        section.title ? (
          <section
            key={section.name}
            id={id(section.name)}
            className="vs-form-section"
            aria-labelledby={`${id(section.name)}-title`}
            data-section={section.name}
          >
            <header className="vs-form-section-head">
              <h2 id={`${id(section.name)}-title`}>{section.title}</h2>
              {section.description ? <p className="vs-field-help">{section.description}</p> : null}
            </header>
            {section.content}
          </section>
        ) : (
          <div key={section.name} className="vs-form-section" data-section={section.name}>
            {section.content}
          </div>
        ),
      )}
    </div>
  )
}

/**
 * Scroll to the field at `path`, or the nearest one around it that the form
 * shows, focus its first control and mark it for a moment. An input that can
 * go further, such as rich text to the block clicked, says so with
 * `data-focus-path` and is handed the rest of the path in a cancelable
 * `vandra:focus-path` event; cancelling it means it took the focus.
 */
function focusPath(path: Path) {
  // After the Edit view has been drawn.
  window.setTimeout(() => {
    let best: HTMLElement | undefined
    let depth = -1
    for (const cell of document.querySelectorAll<HTMLElement>('.vs-form [data-path]')) {
      let at: Path
      try {
        at = JSON.parse(cell.dataset.path ?? '[]') as Path
      } catch {
        continue
      }
      if (at.length <= depth || at.length > path.length) continue
      if (at.every((segment, i) => JSON.stringify(segment) === JSON.stringify(path[i]))) {
        best = cell
        depth = at.length
      }
    }
    if (!best) return
    best.scrollIntoView({ block: 'center' })
    const inner = best.querySelector<HTMLElement>('[data-focus-path]')
    const rest = path.slice(depth)
    const took =
      inner !== null &&
      rest.length > 0 &&
      !inner.dispatchEvent(new CustomEvent('vandra:focus-path', { detail: rest, cancelable: true }))
    if (!took)
      best
        .querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"], button')
        ?.focus({ preventScroll: true })
    best.classList.remove('vs-form-cell-found')
    void best.offsetWidth
    best.classList.add('vs-form-cell-found')
  }, 50)
}

/** Scroll to the field an issue is about, and focus its first control. */
function focusField(issue: ValidationIssue) {
  const name = issue.path.find((segment) => typeof segment === 'string')
  if (typeof name !== 'string') return
  // After the Edit view has been drawn.
  window.setTimeout(() => {
    const field = document.querySelector<HTMLElement>(`.vs-form [data-field="${CSS.escape(name)}"]`)
    if (!field) return
    field.scrollIntoView({ block: 'center' })
    field.querySelector<HTMLElement>('input, textarea, select, button, [contenteditable="true"]')?.focus()
  }, 50)
}

const STATE_DOT: Partial<Record<DocumentHeaderState['status'], 'draft' | 'changed' | 'published'>> = {
  draft: 'draft',
  changed: 'changed',
  published: 'published',
  live: 'published',
}

export function DocumentHeader({
  document: doc,
  type,
  title,
  state,
  back,
  actions,
}: StudioSlotProps['DocumentHeader']) {
  const dot = STATE_DOT[state.status]
  return (
    <header className="vs-doc-head">
      {back ? (
        <Button
          size="sm"
          variant="quiet"
          icon={icons.ArrowLeft}
          className="vs-doc-back"
          onClick={back.onBack}
        >
          {back.label}
        </Button>
      ) : null}
      <div className="vs-doc-head-row">
        <div className="vs-doc-title">
          <p className="vs-doc-type">
            {typeLabel(type)}
            {typeof doc._locale === 'string' ? ` · ${doc._locale}` : ''}
          </p>
          <h1>{title}</h1>
          <p className="vs-status-line">
            <span className="vs-status" data-testid="status">
              {dot ? <span className={`vs-status-dot vs-status-${dot}`} aria-hidden="true" /> : null}
              <span>{state.statusText}</span>
            </span>
            <span
              className={state.saveFailed ? 'vs-text-danger' : 'vs-muted'}
              data-testid="save-state"
              aria-live="polite"
            >
              {state.saveText}
            </span>
            {typeof doc._updatedAt === 'string' ? (
              <span className="vs-muted">Last changed {formatTime(doc._updatedAt)}</span>
            ) : null}
          </p>
        </div>
        <div className="vs-actions">{actions}</div>
      </div>
    </header>
  )
}

export function DocumentViews({ views, current, onChange }: StudioSlotProps['DocumentViews']) {
  return (
    <Tabs label="Document views" value={current} onChange={onChange} items={views} className="vs-doc-views" />
  )
}

export function DocumentActions({ actions }: StudioSlotProps['DocumentActions']) {
  const primary = actions.find((action) => action.primary)
  const rest = actions.filter((action) => action !== primary)
  return (
    <>
      {primary ? (
        <Button variant="primary" disabled={primary.disabled} onClick={primary.run}>
          {primary.label}
        </Button>
      ) : null}
      {rest.length ? (
        <Menu
          trigger={<IconButton icon={icons.More} label="More actions" />}
          items={rest.map((action) => ({
            label: action.label,
            onSelect: action.run,
            ...(action.disabled ? { disabled: true } : {}),
            ...(action.danger ? { danger: true } : {}),
          }))}
        />
      ) : null}
    </>
  )
}

/** The Problems view: everything to fix before publishing, each a way to the field. */
function ProblemsView({
  issues,
  onPick,
}: {
  issues: ValidationIssue[]
  onPick(issue: ValidationIssue): void
}) {
  if (issues.length === 0)
    return (
      <EmptyState title="Nothing to fix" icon={icons.Success}>
        This document can be published.
      </EmptyState>
    )
  return (
    <div data-testid="issues" className="vs-problems">
      <p className="vs-muted">Fix these before publishing.</p>
      <ul className="vs-rows" aria-label="Problems">
        {issues.map((issue) => (
          <li key={issueLabel(issue)}>
            <ListRow onSelect={() => onPick(issue)} leading={<icons.Error />} title={issueLabel(issue)} />
          </li>
        ))}
      </ul>
    </div>
  )
}

const PREVIEW_KEY = 'vandra.studio.preview'

/** Whether the preview pane was open last time, so it stays open from one document to the next. */
function readPreviewOpen(): boolean {
  try {
    return window.localStorage.getItem(PREVIEW_KEY) === 'open'
  } catch {
    return false
  }
}

function writePreviewOpen(open: boolean): void {
  try {
    if (open) window.localStorage.setItem(PREVIEW_KEY, 'open')
    else window.localStorage.removeItem(PREVIEW_KEY)
  } catch {
    // Storage is off. The pane just starts closed next time.
  }
}
