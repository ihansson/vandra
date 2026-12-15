/** One document: its generated form, its save state, and the draft and publish controls. */
import type { FieldManifest, ValidationIssue } from '@vandra/core'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { type StudioError, toStudioError } from '../adapter.js'
import { diffDocuments } from '../history.js'
import { ASSET_TYPE, documentTitle, findType, humanize, indexIssues, typeLabel } from '../model.js'
import { DocumentSession } from '../session.js'
import { formatTime, PendingContext, useStudio } from './context.js'
import { FieldSet } from './fields.js'
import { Compare, ConflictPanel } from './history.js'
import { PreviewPane, UsedByPanel, usePreviewLink } from './panels.js'
import { AssetThumb, formatSize } from './pickers.js'
import { DocumentViewLinks } from './plugin-screens.js'

/** Set by upload, not by hand. */
const ASSET_FIXED = ['filename', 'mimeType', 'size', 'hash', 'width', 'height', 'lqip']

export interface DocumentEditorProps {
  id?: string
  create?: { type: string; locale?: string }
  onCreated?(id: string): void
}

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

export function DocumentEditor({ id, create, onCreated }: DocumentEditorProps) {
  const studio = useStudio()
  const { api, manifest, capabilities, bump, navigate } = studio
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
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionFailure>()
  const [showIssues, setShowIssues] = useState(false)
  const [previewing, setPreviewing] = useState(readPreviewOpen)
  const preview = usePreviewLink(
    state.isNew ? undefined : session.documentId,
    state.doc?._type ?? create?.type ?? '',
    state.save === 'saved' ? state.doc?._rev : undefined,
    previewing,
  )
  const togglePreview = (open: boolean) => {
    setPreviewing(open)
    writePreviewOpen(open)
  }

  // Someone signed in again after the sign-in ran out: send what was kept.
  const { signIn } = studio
  const signedInEpoch = useSyncExternalStore(signIn.subscribe, () => signIn.getState().epoch)
  useEffect(() => {
    if (signedInEpoch > 0) void session.resume()
  }, [session, signedInEpoch])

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

  const issues = useMemo(() => indexIssues(state.issues), [state.issues])
  const doc = state.doc

  if (state.status === 'loading') return <p className="vs-empty">Loading…</p>
  if (state.status === 'missing')
    return <p className="vs-empty">There is no document with this id, or you cannot read it.</p>
  if (state.status === 'error' || !doc)
    return <p className="vs-issues">{state.error?.message ?? 'The document could not be loaded.'}</p>

  const type = findType(manifest, doc._type)
  if (!type) return <p className="vs-issues">The schema has no type named “{doc._type}”.</p>

  const isAsset = type.name === ASSET_TYPE
  const fields: Record<string, FieldManifest> = { ...type.fields }
  if (isAsset) for (const name of ASSET_FIXED) delete fields[name]

  /** Run a lifecycle operation after saving, then read the document again. */
  const act = async (run: () => Promise<unknown>, after?: () => void) => {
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
            act(() => api['documents.publish']({ documents: [documentId, ...others].map((id) => ({ id })) })),
        }
      } else if (failed.code === 'conflict' && details.reason === 'base_changed') {
        retry = {
          label: 'Publish this version anyway',
          run: () => act(() => api['documents.publish']({ documents: [{ id: documentId }], force: true })),
        }
        if (typeof details.published === 'object' && typeof details.draft === 'object')
          compare = {
            published: details.published as Record<string, unknown>,
            draft: details.draft as Record<string, unknown>,
          }
      }
      setFailure({ error: failed, ...(retry ? { retry } : {}), ...(compare ? { compare } : {}) })
      if (failed.code === 'validation') setShowIssues(true)
    } finally {
      setBusy(false)
    }
  }

  const documentId = () => session.documentId as string
  const rev = () => {
    const value = session.revision
    return value !== undefined ? { ifRev: value } : {}
  }
  const publish = () => act(() => api['documents.publish']({ documents: [{ id: documentId(), ...rev() }] }))
  const unpublish = () => act(() => api['documents.unpublish']({ id: documentId() }))
  const discard = () => {
    if (!window.confirm('Discard the changes in this draft? The published version stays as it is.')) return
    const gone = !state.hasPublished
    void act(
      () => api['documents.discardDraft']({ id: documentId(), ...rev() }),
      gone ? () => navigate(`/type/${type.name}`) : undefined,
    )
  }
  const remove = () => {
    if (!window.confirm('Delete this document? Both the draft and the published version are removed.')) return
    void act(
      () => api['documents.delete']({ id: documentId() }),
      () => navigate(isAsset ? '/media' : `/type/${type.name}`),
    )
  }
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

  const pane = previewing && preview ? preview : undefined
  const article = (
    <article className="vs-editor" data-document={doc._id || 'new'}>
      <header className="vs-editor-head">
        <div>
          <p className="vs-muted">
            {typeLabel(type)}
            {typeof doc._locale === 'string' ? ` · ${doc._locale}` : ''}
          </p>
          <h1>{isAsset ? String(doc.filename ?? 'Asset') : documentTitle(manifest, doc)}</h1>
          <p className="vs-status-line">
            <span
              className={`vs-badge${status === 'Published' || status === 'Live' ? ' vs-badge-ok' : ''}`}
              data-testid="status"
            >
              {status}
            </span>
            <span
              className={state.save === 'failed' ? 'vs-text-danger' : 'vs-muted'}
              data-testid="save-state"
              aria-live="polite"
            >
              {saveText}
            </span>
            {doc._updatedAt ? (
              <span className="vs-muted">Last changed {formatTime(doc._updatedAt)}</span>
            ) : null}
          </p>
        </div>
        <div className="vs-actions">
          {state.issues.length > 0 ? (
            <button
              type="button"
              className="vs-button"
              aria-expanded={showIssues}
              onClick={() => setShowIssues(!showIssues)}
            >
              {state.issues.length} to fix before publishing
            </button>
          ) : null}
          {!capabilities.drafts ? (
            <button
              type="button"
              className="vs-button vs-button-primary"
              disabled={busy || (state.save === 'saved' && !state.isNew)}
              onClick={() => void session.flush()}
            >
              {state.isNew ? 'Create' : 'Save'}
            </button>
          ) : (
            <button
              type="button"
              className="vs-button vs-button-primary"
              disabled={busy || conflict || (!state.hasDraft && !state.isNew && state.save === 'saved')}
              onClick={() => void publish()}
            >
              Publish
            </button>
          )}
          {preview ? (
            <button
              type="button"
              className="vs-button"
              aria-pressed={previewing}
              onClick={() => togglePreview(!previewing)}
            >
              Preview
            </button>
          ) : null}
          {capabilities.history && !state.isNew ? (
            <a className="vs-button" href={`#/doc/${doc._id}/history`}>
              History
            </a>
          ) : null}
          {state.isNew ? null : (
            <details className="vs-menu">
              <summary className="vs-button">More</summary>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: closes the menu after one of its buttons is pressed */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the buttons inside handle the keyboard */}
              <div
                className="vs-menu-items"
                onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
              >
                {capabilities.drafts && state.hasPublished ? (
                  <button type="button" disabled={busy} onClick={() => void unpublish()}>
                    Unpublish
                  </button>
                ) : null}
                {capabilities.drafts && state.hasDraft ? (
                  <button type="button" disabled={busy} onClick={discard}>
                    Discard draft
                  </button>
                ) : null}
                {otherLocales.map((locale) => (
                  <button type="button" key={locale} disabled={busy} onClick={() => void translate(locale)}>
                    Translate to {locale}
                  </button>
                ))}
                {type.singleton && !type.localized ? null : (
                  <button type="button" className="vs-text-danger" disabled={busy} onClick={remove}>
                    Delete
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      </header>
      {state.isNew ? null : <DocumentViewLinks id={doc._id as string} type={type.name} />}

      {conflictDetail ? (
        <ConflictPanel key={conflictDetail.theirs._rev} session={session} conflict={conflictDetail} />
      ) : state.error && state.status === 'ready' ? (
        <div className="vs-banner vs-banner-danger" role="alert">
          <p>
            {conflict
              ? 'Someone else changed the same part of this document, so your last changes were not saved.'
              : session.signedOut
                ? 'Your sign-in has run out, so your latest changes are not saved yet. They are kept here and saved as soon as you sign in again.'
                : `Your changes were not saved. ${state.error.message}`}
          </p>
          {session.signedOut ? null : conflict ? (
            <button type="button" className="vs-button" onClick={() => void session.reload()}>
              Load their version
            </button>
          ) : (
            <button type="button" className="vs-button" onClick={() => void session.flush()}>
              Try again
            </button>
          )}
        </div>
      ) : null}

      {failure ? (
        <div className="vs-banner vs-banner-danger" role="alert">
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
          {failure.retry ? (
            <button
              type="button"
              className="vs-button"
              disabled={busy}
              onClick={() => void failure.retry?.run()}
            >
              {failure.retry.label}
            </button>
          ) : null}
          <button type="button" className="vs-button vs-button-quiet" onClick={() => setFailure(undefined)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {showIssues && state.issues.length > 0 ? (
        <div className="vs-banner" data-testid="issues">
          <p>
            <strong>Before this can be published</strong>
          </p>
          <ul>
            {state.issues.map((issue) => (
              <li key={issueLabel(issue)}>{issueLabel(issue)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {isAsset ? (
        <div className="vs-asset-summary">
          <AssetThumb asset={doc} full />
          <p className="vs-muted">
            {String(doc.mimeType ?? '')} · {formatSize(doc.size)}
            {doc.width && doc.height ? ` · ${String(doc.width)} × ${String(doc.height)}` : ''}
          </p>
        </div>
      ) : null}

      {type.description ? <p className="vs-help">{type.description}</p> : null}
      <div className="vs-form">
        <PendingContext.Provider value={session}>
          <FieldSet
            fields={fields}
            path={[]}
            value={doc}
            doc={doc}
            onChange={(steps) => session.change(steps)}
            issues={issues}
            readOnly={conflict}
            epoch={state.epoch}
          />
        </PendingContext.Provider>
      </div>
      {state.isNew ? null : <UsedByPanel id={doc._id} />}
    </article>
  )
  if (!pane) return article
  return (
    <div className="vs-with-preview">
      {article}
      <PreviewPane link={pane} onClose={() => togglePreview(false)} />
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
