/** One document: its generated form, its save state, and the draft and publish controls. */
import type {
  FieldManifest,
  Path,
  StegaSource,
  StudioFieldGroup,
  TypeManifest,
  ValidationIssue,
} from '@vandracms/core'
import {
  Avatar,
  Banner,
  Button,
  Count,
  Dialog,
  EmptyState,
  IconButton,
  icons,
  ListRow,
  Menu,
  Skeleton,
  Tabs,
  Tooltip,
  useStrings,
  useToast,
  VisuallyHidden,
} from '@vandracms/ui'
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { type StudioError, toStudioError } from '../adapter.js'
import { hasWarnings, readCollapsed, schemaText, writeCollapsed } from '../conditions.js'
import { diffDocuments } from '../history.js'
import { keptKey } from '../kept.js'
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
import {
  type DocumentActionEntry,
  MarkerTargetContext,
  runPluginCommand,
  useDocumentActions,
  useDocumentBadges,
  useDocumentCommands,
  useDocumentViews,
} from '../plugins.js'
import { DocumentSession, type SessionState } from '../session.js'
import {
  type DocumentAction,
  type DocumentHeaderState,
  type DocumentViewItem,
  type FormSection,
  Slot,
  type StudioSlotProps,
} from '../slots.js'
import { englishStrings, type Translate, translator, useT } from '../strings/index.js'
import { isPublishShortcut, shortcutText, useCommands } from './commands.js'
import { formatTime, PendingContext, relativeTime, useLoad, useNow, useStudio } from './context.js'
import { FieldSet, FormLanguageContext, hasLocalizedFields, languageName, WarningsContext } from './fields.js'
import { Compare, ConflictScreen, HistoryView, useActorLabel } from './history.js'
import { JsonInspector } from './inspector.js'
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

function issueLabel(issue: ValidationIssue, t: Translate): string {
  const where = issue.path
    .map((segment) => (typeof segment === 'object' ? '' : humanize(String(segment))))
    .filter(Boolean)
    .join(' › ')
  return where ? t('problems.at', { where, message: issue.message }) : issue.message
}

interface ActionFailure {
  error: StudioError
  retry?: { label: string; run(): Promise<void> }
  /** For a publish over a changed published copy: the two versions. */
  compare?: { published: Record<string, unknown>; draft: Record<string, unknown> }
}

export function DocumentEditor({ id, create, onCreated, view = 'edit', field }: DocumentEditorProps) {
  const studio = useStudio()
  const t = useT()
  const { api, manifest, capabilities, bump, kept } = studio
  // Where a document not created yet is found again, should it be left before its first save works.
  const [startedAt] = useState(() => window.location.hash.replace(/^#/, ''))
  const [session] = useState(
    () =>
      // Left with unsaved changes: go on with those.
      kept.find(keptKey(studio.signIn.getState().actor.id, id, startedAt)) ??
      new DocumentSession({
        api,
        drafts: capabilities.drafts,
        onWrite: bump,
        self: studio.self.id,
        warnings: manifest.types.some((entry) => hasWarnings(entry.fields)),
        ...(id !== undefined ? { id } : {}),
        ...(create ? { create } : {}),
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

  const onCreatedRef = useRef(onCreated)
  onCreatedRef.current = onCreated
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once for each session, with what holds when it is left
  useEffect(() => {
    // Only while this editor is shown: a document created after it was left must not take the person back.
    session.onCreated((created) => onCreatedRef.current?.(created))
    if (kept.claim(session)) void session.resume().then(() => session.refresh())
    else void session.load()
    return () => {
      session.onCreated(undefined)
      const left = session.getState().doc
      const route = session.documentId !== undefined ? docRoute(session.documentId) : startedAt
      const actor = signIn.getState().actor.id
      kept.leave({
        key: keptKey(actor, session.documentId, startedAt),
        session,
        route,
        title: left ? documentTitle(manifest, left, t) : '',
        actor,
      })
    }
  }, [session])

  // A save that did not get through goes again when the connection is back.
  useEffect(() => {
    const again = () => {
      if (session.canRetry) void session.resume()
    }
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [session])

  // Content changed elsewhere, such as another tab or an agent. Take it when nothing here is unsaved.
  // Watching starts again for whoever signs in, with the Studio's own, so the feed is theirs.
  const { adapter } = studio
  const actorId = useSyncExternalStore(signIn.subscribe, () => signIn.getState().actor.id)
  useEffect(() => {
    void actorId
    const refresh = () => void session.refresh()
    // Without change notifications, coming back to the window is the moment to look again.
    if (!adapter.watch) {
      window.addEventListener('focus', refresh)
      return () => window.removeEventListener('focus', refresh)
    }
    // Only a change to this document, or one whose documents are not known, is a reason to read again.
    return adapter.watch((change) => {
      const open = session.documentId
      if (open !== undefined && (!change.ids || change.ids.includes(open))) refresh()
    })
  }, [adapter, session, actorId])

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
      ? String(doc.filename ?? t('document.asset'))
      : documentTitle(manifest, doc, t)
    : undefined
  const openedId = state.isNew ? undefined : doc?._id
  const openedType = doc?._type
  useEffect(() => {
    if (openedId && openedType) opened({ id: openedId, type: openedType, title: openedTitle ?? openedId })
  }, [opened, openedId, openedType, openedTitle])

  if (state.status === 'loading') return <LoadingDocument />
  if (state.status === 'missing')
    return (
      <EmptyState title={t('document.notFound')} icon={icons.Document}>
        {t('document.notFound.hint')}
      </EmptyState>
    )
  if (state.status === 'error' || !doc)
    return (
      <div className="vs-region-note">
        <Banner tone="danger" title={t('document.loadFailed')}>
          {state.error?.message}
        </Banner>
      </div>
    )
  const type = findType(manifest, doc._type)
  if (!type)
    return (
      <div className="vs-region-note">
        <Banner tone="danger">{t('shell.noType', { name: doc._type })}</Banner>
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
  const strings = useStrings()
  const t = translator(strings)
  const { api, manifest, capabilities, bump, navigate, signIn } = studio
  // Names for whoever else is editing, asked once each.
  const nameOf = useActorLabel(state.editors.map((editor) => editor.id))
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
  const warnings = useMemo(() => indexIssues(state.warnings), [state.warnings])
  const pluginViews = useDocumentViews(type.name)
  const pluginActions = useDocumentActions(type.name)
  const pluginBadges = useDocumentBadges(type.name)
  const [openAction, setOpenAction] = useState<DocumentActionEntry>()
  const pluginCommands = useDocumentCommands(type.name)
  const [inspecting, setInspecting] = useState(false)
  // One language for every localised field of the form, so a translator moves through them in it.
  const [formLocale, setFormLocale] = useState(manifest.defaultLocale ?? manifest.locales[0] ?? '')
  const formLanguage = useMemo(() => ({ locale: formLocale, setLocale: setFormLocale }), [formLocale])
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
  // Plugins' field markers are for a saved document's own fields, not a file's and not while a conflict is open.
  const markerTarget = useMemo(
    () => (state.isNew || type.name === ASSET_TYPE ? null : { documentId: doc._id, schemaType: type }),
    [state.isNew, type, doc._id],
  )

  // What this person may do to this document (spec section 14): what they may not is not offered.
  // The permissions they hold answer first; `system.permissions` then answers for this document.
  const { permissions } = studio
  const allowed = useLoad(
    async () =>
      state.isNew ? null : ((await api['system.permissions']({ id: doc._id })).document?.operations ?? null),
    [doc._id, state.isNew, state.hasDraft, state.hasPublished],
  )
  /** Held, and not refused for this document by its own answer, where `system.permissions` gives one. */
  const holds = (permission: string) => permissions.has(permission) && allowed.data?.[permission] !== false
  const may = (operation: string) => holds(`documents.${operation}`)

  const isAsset = type.name === ASSET_TYPE
  const fields: Record<string, FieldManifest> = { ...type.fields }
  if (isAsset) for (const name of ASSET_FIXED) delete fields[name]

  /** Save all that was typed, also what the rich text editor has yet to report. When it could not be, say so. */
  const saveAll = async () => {
    commitTyped()
    if (await session.saveAll()) return true
    // A failed save shows its own banner.
    if (session.getState().save !== 'failed') toast({ title: t('document.stillSaving'), tone: 'danger' })
    return false
  }

  /** Run a lifecycle operation after saving, then read the document again. `done` is the toast it ends with. */
  const act = async (run: () => Promise<unknown>, after?: () => void, done?: string) => {
    setBusy(true)
    setFailure(undefined)
    try {
      if (!(await saveAll())) return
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
          label: t('document.publishWith', { count: others.length }),
          run: () =>
            act(
              () => api['documents.publish']({ documents: [documentId, ...others].map((id) => ({ id })) }),
              undefined,
              t('document.publishedWith', { count: others.length }),
            ),
        }
      } else if (failed.code === 'conflict' && details.reason === 'base_changed') {
        retry = {
          label: t('document.publishAnyway'),
          run: () =>
            act(
              () => api['documents.publish']({ documents: [{ id: documentId }], force: true }),
              undefined,
              t('document.published'),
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

  /** The document is gone, and with it anything typed since. */
  const leaveFor = (route: string) => () => {
    session.abandon()
    navigate(route)
  }
  const documentId = () => session.documentId as string
  const rev = () => {
    const value = session.revision
    return value !== undefined ? { ifRev: value } : {}
  }
  const publish = async (done = t('document.published')) => {
    // A new document is created first, which says what is left to fill in.
    setBusy(true)
    const complete = await saveAll()
    setBusy(false)
    if (!complete) return
    const now = session.getState()
    // Known problems: go to the first one, rather than ask the server to refuse.
    const blocking = blockingIssues(now.issues)
    const first = blocking[0]
    if (first) {
      setFailure(undefined)
      choose('edit')
      focusField(first)
      toast({ title: t('document.publish.blocked', { title, count: blocking.length }), tone: 'danger' })
      return
    }
    await act(
      () => api['documents.publish']({ documents: [{ id: documentId(), ...rev() }] }),
      undefined,
      done,
    )
  }
  // A copy starts as a new draft of its own. Values that must be unique are left out, for the editor to give.
  const duplicate = () =>
    act(
      async () => {
        const source = session.getState().doc ?? doc
        const copy = Object.fromEntries(
          Object.entries(source).filter(([name]) => !name.startsWith('_') && !type.fields[name]?.unique),
        )
        const result = await api['documents.create']({
          type: type.name,
          ...(typeof source._locale === 'string' ? { locale: source._locale } : {}),
          document: copy,
        })
        navigate(docRoute(result.document._id))
      },
      () => {},
      t('document.duplicated'),
    )
  // Unpublishing takes the document off the live site, so it asks first.
  const unpublish = () =>
    setConfirming({
      title: t('document.unpublish.title'),
      body: t('document.unpublish.body'),
      label: t('document.unpublish'),
      run: () =>
        void act(
          () => api['documents.unpublish']({ id: documentId() }),
          undefined,
          t('document.unpublished'),
        ),
    })
  const discard = () => {
    const gone = !state.hasPublished
    setConfirming({
      title: t('document.discard.title'),
      body: gone ? t('document.discard.neverPublished') : t('document.discard.body'),
      label: t('document.discard'),
      run: () =>
        void act(
          () => api['documents.discardDraft']({ id: documentId(), ...rev() }),
          gone ? leaveFor(`/type/${type.name}`) : undefined,
          t('document.discarded'),
        ),
    })
  }
  const remove = () =>
    setConfirming({
      title: t('document.delete.title'),
      body: t('document.delete.body'),
      label: t('document.delete'),
      run: () =>
        void act(
          () => api['documents.delete']({ id: documentId() }),
          leaveFor(isAsset ? '/media' : `/type/${type.name}`),
          t('document.deleted', { title }),
        ),
    })
  // A plugin's action works on the saved document, so what was typed is saved first.
  const openPluginAction = async (entry: DocumentActionEntry) => {
    setBusy(true)
    const complete = await saveAll()
    setBusy(false)
    if (!complete) return
    setOpenAction(entry)
  }
  const pluginActionDone = (message?: string) => {
    setOpenAction(undefined)
    bump()
    void session.reload()
    if (message) toast({ title: message, tone: 'ok' })
  }
  const translate = (locale: string) =>
    act(
      async () => {
        const result = await api['documents.createTranslation']({ id: documentId(), locale })
        navigate(`/doc/${result.document._id}`)
      },
      () => {},
    )

  const saveText =
    state.save === 'saving'
      ? t('document.save.saving')
      : state.save === 'failed'
        ? t('document.save.failed')
        : state.save === 'unsaved'
          ? t('document.save.unsaved')
          : state.isNew
            ? t('document.save.new')
            : t('document.save.saved')
  const conflict = state.error?.code === 'conflict'
  const conflictDetail = conflict ? session.conflict : undefined
  const otherLocales =
    type.localized && !state.isNew ? manifest.locales.filter((locale) => locale !== doc._locale) : []
  const failureIssues = Array.isArray(failure?.error.details?.issues)
    ? (failure.error.details.issues as Array<ValidationIssue & { id?: string }>)
    : []
  // This document's own problems are in the form and the Problems view. Only other documents' are listed here.
  const ownIssues = failureIssues.filter((issue) => !issue.id || issue.id === doc._id)
  const otherIssues = failureIssues.filter((issue) => issue.id && issue.id !== doc._id)

  const title = isAsset ? String(doc.filename ?? t('document.asset')) : documentTitle(manifest, doc, t)
  // A file goes live with the document that uses it, so it says where it is used, not whether it is published.
  const headerStatus: DocumentHeaderState['status'] = state.isNew
    ? 'new'
    : isAsset
      ? 'file'
      : !capabilities.drafts
        ? 'live'
        : state.hasDraft
          ? state.hasPublished
            ? 'changed'
            : 'draft'
          : 'published'
  const status =
    headerStatus === 'file'
      ? !usedBy.data
        ? ''
        : usedBy.data.items.length === 0
          ? t('document.file.unused')
          : usedBy.data.more
            ? t('document.file.usedByMany', { count: usedBy.data.items.length })
            : t('document.file.usedBy', { count: usedBy.data.items.length })
      : headerStatus === 'new' || headerStatus === 'live'
        ? t(`document.state.${headerStatus}`)
        : t(`ui.state.${headerStatus}`)
  const publishKeys = shortcutText('P', { alt: true, ctrl: t('keys.ctrl'), altName: t('keys.alt') })

  const actions: DocumentAction[] = []
  if (isAsset) {
    // Changes to a file in use wait in a draft like any document's; "Apply" is the word for making them current.
    if (capabilities.drafts && state.hasDraft && state.hasPublished && may('publish'))
      actions.push({
        id: 'publish',
        label: t('document.file.apply'),
        primary: true,
        disabled: busy || conflict,
        shortcut: publishKeys,
        run: () => void publish(t('document.file.applied')),
      })
  } else if (!capabilities.drafts)
    actions.push({
      id: 'save',
      label: state.isNew ? t('document.create') : t('document.save'),
      primary: true,
      disabled: busy || (state.save === 'saved' && !state.isNew),
      run: () => void saveAll(),
    })
  else if (may('publish'))
    actions.push({
      id: 'publish',
      label: t('document.publish'),
      primary: true,
      disabled: busy || conflict || (!state.hasDraft && !state.isNew && state.save === 'saved'),
      shortcut: publishKeys,
      run: () => void publish(),
    })
  if (!state.isNew) {
    // Translations first; what removes or takes down comes last, so none of it is the first choice anywhere.
    if (may('createTranslation'))
      for (const locale of otherLocales)
        actions.push({
          id: `translate:${locale}`,
          label: t('document.translateTo', { locale }),
          disabled: busy,
          run: () => void translate(locale),
        })
    if (!isAsset && !(type.singleton && !type.localized) && permissions.has('documents.create'))
      actions.push({
        id: 'duplicate',
        label: t('document.duplicate'),
        disabled: busy || conflict,
        run: () => void duplicate(),
      })
    // Plugins' actions, such as scheduling, after the Studio's own and before what removes. Not on files.
    if (!isAsset)
      for (const entry of pluginActions)
        if (!entry.permission || holds(entry.permission))
          actions.push({
            id: `plugin:${entry.key}`,
            label: entry.title,
            disabled: busy || conflict,
            run: () => void openPluginAction(entry),
          })
    // A file never published goes away with Delete; one in use keeps its published version.
    if (capabilities.drafts && state.hasDraft && may('discardDraft') && !(isAsset && !state.hasPublished))
      actions.push({
        id: 'discard',
        label: isAsset ? t('document.file.discard') : t('document.discard'),
        disabled: busy,
        run: discard,
      })
    if (capabilities.drafts && state.hasPublished && may('unpublish') && !isAsset)
      actions.push({
        id: 'unpublish',
        label: t('document.unpublish'),
        danger: true,
        disabled: busy,
        run: unpublish,
      })
    if (!(type.singleton && !type.localized) && may('delete'))
      actions.push({ id: 'delete', label: t('document.delete'), danger: true, disabled: busy, run: remove })
  }

  const views: DocumentViewItem[] = [
    { value: 'edit', label: t('document.view.edit') },
    { value: 'history', label: t('document.view.history'), hidden: !capabilities.history || state.isNew },
    {
      value: 'used-by',
      label: t('document.view.usedBy'),
      hidden: state.isNew,
      ...(usedBy.data ? { count: usedBy.data.items.length } : {}),
    },
    {
      value: 'problems',
      label: t('document.view.problems'),
      count: state.issues.length,
      countTone: 'danger',
      countLabel: t('form.problems', { count: state.issues.length }),
      hidden: state.issues.length === 0 && state.warnings.length === 0 && view !== 'problems',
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
  const languageChoices =
    manifest.locales.length > 1 && hasLocalizedFields(fields)
      ? manifest.locales.filter((locale) => locale !== formLocale)
      : []
  const commandKey = JSON.stringify([
    languageChoices,
    pluginCommands.map((entry) => [entry.plugin, entry.key, entry.title]),
    doc._id,
    title,
    actions.map((action) => [action.id, action.disabled]),
    views.map((entry) => [entry.value, entry.hidden]),
    preview !== undefined,
    previewing,
  ])
  // The palette lists what takes the document down or away last, so Enter on an open palette never runs it.
  const command = (action: DocumentAction) => ({
    id: `action:${action.id}`,
    label: action.label,
    hint: title,
    group: t('palette.group.document'),
    ...(action.danger ? { icon: icons.Warning } : {}),
    ...(action.shortcut ? { shortcut: action.shortcut } : {}),
    run: action.run,
  })
  const ready = actions.filter((action) => !action.disabled)
  useCommands(
    [
      ...ready.filter((action) => !action.danger && action.id !== 'discard').map(command),
      ...views
        .filter((entry) => !entry.hidden && entry.value !== shown)
        .map((entry) => ({
          id: `view:${entry.value}`,
          label: t('document.showView', { view: entry.label, viewLower: entry.label.toLowerCase() }),
          hint: title,
          group: t('palette.group.document'),
          run: () => choose(entry.value),
        })),
      ...languageChoices.map((locale) => {
        const language = languageName(locale, strings.locale)
        return {
          id: `language:${locale}`,
          label: t('document.showLanguage', { language }),
          hint: title,
          group: t('palette.group.document'),
          icon: icons.Language,
          keywords: [locale],
          run: () => {
            setFormLocale(locale)
            if (shown !== 'edit') choose('edit')
          },
        }
      }),
      ...pluginCommands.map((entry) => ({
        id: `plugin:${entry.plugin}:${entry.key}`,
        label: entry.title,
        hint: title,
        group: t('palette.group.document'),
        icon: icons.Command,
        ...(entry.keywords ? { keywords: [...entry.keywords] } : {}),
        run: () =>
          runPluginCommand(
            entry,
            {
              manifest,
              capabilities,
              api,
              navigate,
              strings,
              notify: (message, tone) => toast({ title: message, ...(tone ? { tone } : {}) }),
              ...(state.isNew ? {} : { documentId: doc._id }),
              schemaType: type,
              document: session.getState().doc ?? doc,
            },
            (problem) =>
              toast({ title: t('plugin.commandFailed', { title: entry.title, problem }), tone: 'danger' }),
          ),
      })),
      {
        id: 'inspect',
        label: t('document.inspect'),
        hint: title,
        group: t('palette.group.document'),
        icon: icons.Braces,
        keywords: ['json', 'raw', 'source'],
        run: () => setInspecting(true),
      },
      ...(preview
        ? [
            {
              id: 'preview',
              label: previewing ? t('document.preview.close') : t('document.preview.open'),
              hint: title,
              group: t('palette.group.document'),
              run: () => togglePreview(!previewing),
            },
          ]
        : []),
      ...ready.filter((action) => action.danger || action.id === 'discard').map(command),
    ],
    commandKey,
  )

  // Cmd (Ctrl) + Alt + P publishes from anywhere in the Studio while this document is open.
  const publishAction = actions.find((action) => action.id === 'publish')
  const runPublish = useRef<(() => void) | undefined>(undefined)
  runPublish.current = publishAction && !publishAction.disabled ? publishAction.run : undefined
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isPublishShortcut(event) || event.isComposing) return
      event.preventDefault()
      runPublish.current?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
          saved: state.save === 'saved' && !state.isNew,
          editors: state.editors.map((editor) => {
            const avatarUrl = studio.actors.profiles.get(editor.id)?.avatarUrl
            return {
              id: editor.id,
              name: nameOf(editor.id),
              at: new Date(editor.at).toISOString(),
              ...(avatarUrl ? { avatarUrl } : {}),
            }
          }),
        },
        ...(shell.back ? { back: shell.back } : {}),
        ...(pluginBadges.length && !state.isNew && !isAsset
          ? {
              badges: pluginBadges.map((entry) => {
                const Badge = entry.component
                return (
                  <PluginBoundary key={entry.key} plugin={entry.plugin} kind="badge" title={entry.key}>
                    <Badge
                      documentId={doc._id}
                      schemaType={type}
                      document={doc}
                      api={api}
                      strings={strings}
                      version={studio.version}
                    />
                  </PluginBoundary>
                )
              }),
            }
          : {}),
        actions: (
          <>
            {preview ? (
              <Button
                variant="quiet"
                icon={icons.Split}
                aria-pressed={previewing}
                aria-label={t('document.preview')}
                className="vs-doc-preview"
                onClick={() => togglePreview(!previewing)}
              >
                <span className="vs-btn-text">{t('document.preview')}</span>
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
        warnings={state.warnings}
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
        <PluginBoundary key={pluginView.key} plugin={pluginView.plugin} kind="view" title={pluginView.title}>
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
              strings={strings}
              version={studio.version}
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
              {String(doc.mimeType ?? '')} · {formatSize(doc.size, strings)}
              {doc.width && doc.height ? ` · ${String(doc.width)} × ${String(doc.height)}` : ''}
            </p>
          </div>
        ) : null}
        {type.description ? <p className="vs-doc-description">{type.description}</p> : null}
        <PendingContext.Provider value={session}>
          <MarkerTargetContext.Provider value={markerTarget}>
            <WarningsContext.Provider value={warnings}>
              <FormLanguageContext.Provider value={formLanguage}>
                <Slot
                  name="Form"
                  Default={Form}
                  props={{
                    document: doc,
                    type,
                    readOnly: conflict,
                    sections: formSections(type, fields, issues, t, (path, written) =>
                      schemaText(strings, path, written),
                    ).map((section) => ({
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
              </FormLanguageContext.Provider>
            </WarningsContext.Provider>
          </MarkerTargetContext.Provider>
        </PendingContext.Provider>
      </>
    )

  return (
    <article className="vs-editor" data-document={doc._id || 'new'}>
      {header}
      {inspecting ? <JsonInspector document={doc} onClose={() => setInspecting(false)} /> : null}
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
                    {t('document.kept.saveAs', { name: signedInAs.name ?? signedInAs.id })}
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => {
                      setAskedEpoch(signedInEpoch)
                      void session.discardKept()
                    }}
                  >
                    {t('document.kept.discard')}
                  </Button>
                </>
              ) : session.signedOut ? null : conflict ? (
                <Button size="sm" onClick={() => void session.reload()}>
                  {t('document.conflict.load')}
                </Button>
              ) : (
                <Button size="sm" onClick={() => void session.flush()}>
                  {t('common.tryAgain')}
                </Button>
              )
            }
          >
            {conflict
              ? t('document.conflict')
              : keptFromAnother
                ? t('document.kept', {
                    before: signedInBefore?.name ?? signedInBefore?.id ?? '',
                    now: signedInAs.name ?? signedInAs.id,
                  })
                : session.signedOut
                  ? t('document.signedOut')
                  : t('document.saveFailed', { message: state.error.message })}
          </Banner>
        ) : null}

        {failure && !(shown === 'problems' && otherIssues.length === 0 && ownIssues.length > 0) ? (
          <Banner
            tone="danger"
            actions={
              <>
                {failure.retry ? (
                  <Button size="sm" disabled={busy} onClick={() => void failure.retry?.run()}>
                    {failure.retry.label}
                  </Button>
                ) : null}
                {ownIssues[0] ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      const first = ownIssues[0]
                      setFailure(undefined)
                      choose('edit')
                      if (first) focusField(first)
                    }}
                  >
                    {t('document.publish.showProblem', { count: ownIssues.length })}
                  </Button>
                ) : null}
                <Button size="sm" variant="quiet" onClick={() => setFailure(undefined)}>
                  {t('ui.dismiss')}
                </Button>
              </>
            }
          >
            <p>
              {ownIssues.length > 0
                ? t('document.publish.blocked', { title, count: ownIssues.length })
                : failure.error.message}
            </p>
            {failure.compare ? (
              <Compare
                type={doc._type}
                differences={diffDocuments(failure.compare.published, failure.compare.draft)}
                left={failure.compare.published}
                right={failure.compare.draft}
                leftLabel={t('document.compare.published')}
                rightLabel={t('document.compare.draft')}
              />
            ) : null}
            {otherIssues.length > 0 ? (
              <ul>
                {otherIssues.map((issue) => (
                  <li key={`${issue.id}:${issueLabel(issue, t)}`}>
                    {`${issue.id}: `}
                    {issueLabel(issue, t)}
                  </li>
                ))}
              </ul>
            ) : null}
          </Banner>
        ) : null}
        {body}
      </div>
      {openAction
        ? (() => {
            const Action = openAction.component
            return (
              <PluginBoundary
                key={openAction.key}
                plugin={openAction.plugin}
                kind="action"
                title={openAction.title}
              >
                <Action
                  documentId={doc._id}
                  schemaType={type}
                  document={doc}
                  manifest={manifest}
                  capabilities={capabilities}
                  api={api}
                  navigate={navigate}
                  strings={strings}
                  close={() => setOpenAction(undefined)}
                  done={pluginActionDone}
                />
              </PluginBoundary>
            )
          })()
        : null}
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
            <Button onClick={() => setConfirming(undefined)}>{t('common.cancel')}</Button>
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

/**
 * Some inputs, such as JSON and tags, write what was typed when they are left.
 * A shortcut does not leave them, so they are left and entered again.
 */
function commitTyped(): void {
  const active = document.activeElement
  if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return
  if (!active.closest('.vs-document-region .vs-form')) return
  active.blur()
  active.focus()
}

/** The issues that stop publishing. A warning does not. */
function blockingIssues(issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.filter((issue) => (issue as { level?: string }).level !== 'warning')
}

/** A question before an action that cannot be undone. */
interface Confirmation {
  title: string
  body: string
  label: string
  run(): void
}

/**
 * The shape of the document while it loads: the header line, the view
 * tabs and a few fields, laid out as the form will be, so a slow store
 * shows where things will appear rather than an empty region.
 */
export function LoadingDocument() {
  const t = useT()
  const field = (key: string, half = false) => (
    <div
      key={key}
      className={half ? 'vs-skeleton-field vs-form-cell vs-form-cell-half' : 'vs-skeleton-field vs-form-cell'}
    >
      <Skeleton width="7rem" height="0.8em" />
      <Skeleton height="var(--vs-control-h)" />
    </div>
  )
  return (
    <div className="vs-editor vs-editor-loading" aria-busy="true" data-testid="document-loading">
      <VisuallyHidden>{t('document.loading')}</VisuallyHidden>
      <div className="vs-doc-head">
        <div className="vs-doc-title">
          <Skeleton width="14rem" height="1.2em" />
          <Skeleton width="6rem" height="0.8em" />
        </div>
        <Skeleton width="5rem" height="var(--vs-control-h)" />
      </div>
      <div className="vs-skeleton-tabs">
        <Skeleton width="2rem" height="0.8em" />
        <Skeleton width="3.5rem" height="0.8em" />
        <Skeleton width="3.5rem" height="0.8em" />
      </div>
      <div className="vs-editor-body">
        <div className="vs-form-fields">
          {field('a')}
          {field('b', true)}
          {field('c', true)}
          {field('d')}
          <div className="vs-skeleton-field vs-form-cell">
            <Skeleton width="7rem" height="0.8em" />
            <Skeleton height="8rem" />
          </div>
        </div>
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
  t: Translate = translator(englishStrings),
  /** Words from the schema in the Studio's language, by their path under `schema.`. */
  text: (path: string, written: string) => string = (_path, written) => written,
): Array<Omit<FormSection, 'content'>> {
  const groups = (type.studio?.groups ?? []) as StudioFieldGroup[]
  const problems = (names: string[]) => names.reduce((sum, name) => sum + issuesUnder(issues, [name]), 0)
  const grouped = new Set(groups.flatMap((group) => group.fields))
  const rest = Object.keys(fields).filter((name) => !grouped.has(name))
  if (groups.length === 0) return [{ name: 'ungrouped', fields: rest, problems: problems(rest) }]
  const sections: Array<Omit<FormSection, 'content'>> = groups.map((group) => {
    const names = group.fields.filter((name) => name in fields)
    const at = `${type.name}.groups.${group.name}`
    return {
      name: group.name,
      title: text(`${at}.title`, group.title ?? humanize(group.name)),
      ...(group.description ? { description: text(`${at}.description`, group.description) } : {}),
      ...(group.collapsed ? { collapsed: true } : {}),
      fields: names,
      problems: problems(names),
    }
  })
  if (rest.length)
    sections.push({
      name: 'ungrouped',
      title: t('form.otherSection'),
      fields: rest,
      problems: problems(rest),
    })
  return sections.filter((section) => section.fields.length > 0)
}

/** How many titled sections a form needs before it shows a row of links to them. */
const SECTION_LINKS_FROM = 3

/**
 * The default `Form`: its sections one after another, each under its title,
 * with a row of links to them when there are three or more. A section's
 * problem count is on its link, or on its heading when there is no link
 * or the section is closed.
 */
export function Form({ sections, type }: StudioSlotProps['Form']) {
  const t = useT()
  const titled = sections.filter((section) => section.title)
  const id = (name: string) => `vs-section-${name}`
  // Which titled sections are closed: as the schema starts them, then as the editor left them in this browser.
  const storageKey = (name: string) => `type:${type.name}:${name}`
  const [closed, setClosed] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      titled.map((section) => [
        section.name,
        readCollapsed(storageKey(section.name), section.collapsed === true),
      ]),
    ),
  )
  const toggle = (name: string, open: boolean) => {
    setClosed((was) => ({ ...was, [name]: !open }))
    writeCollapsed(storageKey(name), !open)
  }
  // With two sections the links would only repeat the first heading two lines below it.
  const linked = titled.length >= SECTION_LINKS_FROM
  return (
    <div className="vs-form">
      {linked ? (
        <nav className="vs-form-nav" aria-label={t('form.sections')}>
          {titled.map((section) => (
            <Button
              key={section.name}
              size="sm"
              variant="quiet"
              onClick={() => {
                if (closed[section.name]) toggle(section.name, true)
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
                <Count tone="danger" aria-label={t('form.problems', { count: section.problems })}>
                  {section.problems}
                </Count>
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
              <h2 id={`${id(section.name)}-title`}>
                <button
                  type="button"
                  className="vs-form-section-toggle"
                  aria-expanded={!closed[section.name]}
                  aria-controls={`${id(section.name)}-body`}
                  data-section-toggle={section.name}
                  onClick={() => toggle(section.name, Boolean(closed[section.name]))}
                >
                  {closed[section.name] ? <icons.ChevronRight /> : <icons.ChevronDown />}
                  {section.title}
                  {(closed[section.name] || !linked) && section.problems ? (
                    <Count tone="danger" aria-label={t('form.problems', { count: section.problems })}>
                      {section.problems}
                    </Count>
                  ) : null}
                </button>
              </h2>
              {section.description ? <p className="vs-field-help">{section.description}</p> : null}
            </header>
            <div id={`${id(section.name)}-body`} hidden={closed[section.name]}>
              {section.content}
            </div>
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
    if (openSection(best)) return focusPath(path)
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

/** Open the collapsed section around an element. True when it was closed, so the caller tries again once it is drawn. */
function openSection(element: HTMLElement): boolean {
  const body = element.closest<HTMLElement>('[hidden]')
  const toggle = body?.closest('section')?.querySelector<HTMLButtonElement>('[data-section-toggle]')
  if (!toggle) return false
  toggle.click()
  return true
}

/** Scroll to the field an issue is about, and focus its first control. */
function focusField(issue: ValidationIssue) {
  const name = issue.path.find((segment) => typeof segment === 'string')
  if (typeof name !== 'string') return
  // After the Edit view has been drawn.
  window.setTimeout(() => {
    const field = document.querySelector<HTMLElement>(`.vs-form [data-field="${CSS.escape(name)}"]`)
    if (!field) return
    if (openSection(field)) return focusField(issue)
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

/**
 * The document's header: one line, pinned while the form scrolls under it.
 * Title, then the type, the state and the save state, then the actions. When
 * the region narrows, the title shortens first, then the type and save
 * state drop out; the actions always stay on the line.
 */
export function DocumentHeader({
  document: doc,
  type,
  title,
  state,
  back,
  actions,
  badges,
}: StudioSlotProps['DocumentHeader']) {
  const dot = STATE_DOT[state.status]
  const strings = useStrings()
  const t = translator(strings)
  const updatedAt = state.status !== 'new' && typeof doc._updatedAt === 'string' ? doc._updatedAt : undefined
  const changed = updatedAt ? formatTime(updatedAt, strings) : ''
  // How long ago, kept current while the document stays open; the exact time is its tooltip.
  const now = useNow(updatedAt ? 30_000 : 0)
  const ago = updatedAt && state.saved ? relativeTime(updatedAt, now, strings) : ''
  const editors = state.editors ?? []
  const together = presenceText(editors, t)
  return (
    <header className="vs-doc-head">
      {back ? (
        <IconButton icon={icons.ArrowLeft} label={back.label} className="vs-doc-back" onClick={back.onBack} />
      ) : null}
      <div className="vs-doc-title">
        <h1 title={title}>{title}</h1>
        <p className="vs-status-line">
          <span className="vs-doc-type">
            {typeLabel(type)}
            {typeof doc._locale === 'string' ? ` · ${doc._locale}` : ''}
          </span>
          <span className="vs-status" data-testid="status-line">
            {dot ? <span className={`vs-status-dot vs-status-${dot}`} aria-hidden="true" /> : null}
            <span data-testid="status">{state.statusText}</span>
          </span>
          {badges ? <span className="vs-doc-badges">{badges}</span> : null}
          <span
            className={state.saveFailed ? 'vs-doc-save vs-text-danger' : 'vs-doc-save vs-muted'}
            data-testid="save-state"
            aria-live="polite"
          >
            {state.saveText}
          </span>
          {ago && updatedAt ? (
            <time
              className="vs-doc-save vs-doc-ago vs-muted"
              dateTime={updatedAt}
              title={t('document.lastChanged', { time: changed })}
              data-testid="changed-ago"
            >
              {ago}
            </time>
          ) : null}
        </p>
      </div>
      {/* Always there, so a screen reader hears when someone starts editing. Empty, it takes no room. */}
      <div
        className="vs-doc-presence"
        role="status"
        data-testid="presence"
        title={
          editors
            .map((editor) =>
              t('presence.lastChange', { name: editor.name, time: relativeTime(editor.at, now, strings) }),
            )
            .join('\n') || undefined
        }
      >
        {editors.length ? (
          <>
            <span className="vs-presence-faces" aria-hidden="true">
              {editors.slice(0, 3).map((editor) => (
                <Avatar
                  key={editor.id}
                  name={editor.name}
                  size={20}
                  {...(editor.avatarUrl ? { src: editor.avatarUrl } : {})}
                />
              ))}
            </span>
            <span className="vs-presence-text">{together}</span>
          </>
        ) : null}
      </div>
      <div className="vs-actions">{actions}</div>
    </header>
  )
}

/** "Ben is also editing", "Ben and Cleo are also editing", "Ben and 2 others are also editing". */
function presenceText(editors: readonly { name: string }[], t: Translate): string {
  const [first, second] = editors
  if (!first) return ''
  if (!second) return t('presence.one', { name: first.name })
  if (editors.length === 2) return t('presence.two', { first: first.name, second: second.name })
  return t('presence.more', { name: first.name, count: editors.length - 1 })
}

export function DocumentViews({ views, current, onChange }: StudioSlotProps['DocumentViews']) {
  const t = useT()
  return (
    <Tabs
      label={t('document.views')}
      value={current}
      onChange={onChange}
      items={views}
      className="vs-doc-views"
    />
  )
}

export function DocumentActions({ actions }: StudioSlotProps['DocumentActions']) {
  const primary = actions.find((action) => action.primary)
  const rest = actions.filter((action) => action !== primary)
  const t = useT()
  return (
    <>
      {primary ? (
        primary.shortcut ? (
          <Tooltip content={primary.label} shortcut={primary.shortcut}>
            <Button variant="primary" disabled={primary.disabled} onClick={primary.run}>
              {primary.label}
            </Button>
          </Tooltip>
        ) : (
          <Button variant="primary" disabled={primary.disabled} onClick={primary.run}>
            {primary.label}
          </Button>
        )
      ) : null}
      {rest.length ? (
        <Menu
          trigger={<IconButton icon={icons.More} label={t('document.moreActions')} />}
          items={rest.map((action) => ({
            label: action.label,
            onSelect: action.run,
            ...(action.shortcut ? { shortcut: action.shortcut } : {}),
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
  warnings,
  onPick,
}: {
  issues: ValidationIssue[]
  warnings: ValidationIssue[]
  onPick(issue: ValidationIssue): void
}) {
  const t = useT()
  const warningList =
    warnings.length > 0 ? (
      <>
        <p className="vs-muted">{t('problems.warnings.intro')}</p>
        <ul className="vs-rows vs-problems-warnings" aria-label={t('problems.warnings')}>
          {warnings.map((warning) => (
            <li key={issueLabel(warning, t)}>
              <ListRow
                onSelect={() => onPick(warning)}
                leading={<icons.Warning />}
                title={issueLabel(warning, t)}
              />
            </li>
          ))}
        </ul>
      </>
    ) : null
  if (issues.length === 0)
    return (
      <>
        <EmptyState title={t('problems.none')} icon={icons.Success}>
          {t('problems.none.hint')}
        </EmptyState>
        {warningList ? <div className="vs-problems">{warningList}</div> : null}
      </>
    )
  return (
    <div data-testid="issues" className="vs-problems">
      <p className="vs-muted">{t('problems.intro')}</p>
      <ul className="vs-rows" aria-label={t('document.view.problems')}>
        {issues.map((issue) => (
          <li key={issueLabel(issue, t)}>
            <ListRow onSelect={() => onPick(issue)} leading={<icons.Error />} title={issueLabel(issue, t)} />
          </li>
        ))}
      </ul>
      {warningList}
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
