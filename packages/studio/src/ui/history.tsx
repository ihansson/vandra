/**
 * The History view, the conflict screen, and the side-by-side comparison
 * both of them draw. Built on `@vandracms/ui`: the timeline is a list of
 * `ListRow`s with roving focus, the comparison is a `DataTable`, and a
 * restore asks in a `Dialog` and answers with a toast.
 */
import { getAtPath, type Path } from '@vandracms/core'
import {
  Avatar,
  Badge,
  Banner,
  Button,
  DataTable,
  type DataTableColumn,
  Dialog,
  EmptyState,
  icons,
  ListRow,
  Select,
  Skeleton,
  type Strings,
  useStrings,
  useToast,
} from '@vandracms/ui'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { toStudioError } from '../adapter.js'
import {
  actorLabel,
  type Difference,
  describeValue,
  diffDocuments,
  type HistoryRow,
  operationLabel,
  pathLabel,
  timeline,
} from '../history.js'
import { pathKey } from '../model.js'
import type { ConflictChoice, DocumentSession, SessionConflict } from '../session.js'
import { englishStrings, type Translate, translator, useT } from '../strings/index.js'
import { useCommands } from './commands.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { docRoute } from './navigation.js'

/** Names for actor ids, filled in as `actors.resolve` answers. */
export function useActorLabel(ids: readonly string[]): (id: string) => string {
  const { actors, self } = useStudio()
  const t = useT()
  const [, setVersion] = useState(0)
  const key = [...new Set(ids)].sort().join('\n')
  useEffect(() => {
    let current = true
    void actors.resolve(key ? key.split('\n') : []).then(() => current && setVersion((n) => n + 1))
    return () => {
      current = false
    }
  }, [actors, key])
  return (id) => actorLabel(id, actors.profiles, self, t)
}

/** A value in a comparison cell. An absent value reads "Not set", quieter. */
function Value({ value }: { value: unknown }) {
  const t = useT()
  const text = describeValue(value, t)
  return text === '—' ? (
    <div className="vs-compare-value vs-compare-unset">{t('common.notSet')}</div>
  ) : (
    <div className="vs-compare-value">{text}</div>
  )
}

interface CompareProps {
  type: string
  differences: Difference[]
  /** The two documents, for naming array items. */
  left: unknown
  right: unknown
  leftLabel: string
  rightLabel: string
  /** With these, each row has a choice between the two sides. */
  choices?: Map<string, ConflictChoice>
  onChoose?(path: Path, choice: ConflictChoice): void
  disabled?: boolean
}

/**
 * Two versions side by side, one row per field that differs. The left side
 * is `before` (theirs, in a conflict), the right `after` (mine). With
 * `onChoose`, each side has a button that keeps it, and the kept side is
 * marked with the selection grey and a check.
 */
export function Compare({
  type,
  differences,
  left,
  right,
  leftLabel,
  rightLabel,
  choices,
  onChoose,
  disabled,
}: CompareProps) {
  const { manifest } = useStudio()
  const t = useT()
  if (differences.length === 0)
    return (
      <EmptyState title={t('compare.none')} icon={icons.Check}>
        {t('compare.none.hint')}
      </EmptyState>
    )
  const label = (difference: Difference) => pathLabel(manifest, type, difference.path, right ?? left, t)
  const side = (which: ConflictChoice, value: unknown, difference: Difference) => {
    const chosen = choices?.get(pathKey(difference.path)) === which
    const words = which === 'theirs' ? t('conflict.keepTheirs') : t('conflict.keepMine')
    return (
      <div className="vs-compare-side" data-side={which}>
        <Value value={value} />
        {onChoose ? (
          <Button
            size="sm"
            // Both choices look like buttons; the kept one carries the check.
            variant="default"
            {...(chosen ? { icon: icons.Check } : {})}
            aria-pressed={chosen}
            aria-label={t('conflict.keepField', { choice: words, field: label(difference) })}
            disabled={disabled}
            onClick={() => onChoose(difference.path, which)}
          >
            {words}
          </Button>
        ) : null}
      </div>
    )
  }
  const columns: DataTableColumn<Difference>[] = [
    { key: 'field', header: t('compare.field'), rowHeader: true, width: '22%', cell: label },
    { key: 'theirs', header: leftLabel, cell: (difference) => side('theirs', difference.before, difference) },
    { key: 'mine', header: rightLabel, cell: (difference) => side('mine', difference.after, difference) },
  ]
  return (
    <DataTable
      className="vs-compare"
      data-testid="compare"
      columns={columns}
      rows={differences}
      rowKey={(difference) => pathKey(difference.path)}
      rowProps={(difference) => ({ 'data-path': pathKey(difference.path) })}
      {...(choices
        ? {
            highlight: (difference: Difference, column: string) =>
              column !== 'field' && choices.get(pathKey(difference.path)) === column,
          }
        : {})}
    />
  )
}

/**
 * A save was refused because someone else changed the same fields. Takes
 * the document's place: a banner that says who and when, then their version
 * and this editor's side by side for each of those fields, so the person
 * keeps either, field by field. Changes to other fields are kept already.
 */
export function ConflictScreen({
  session,
  conflict,
}: {
  session: DocumentSession
  conflict: SessionConflict
}) {
  const [choices, setChoices] = useState(
    () => new Map(conflict.paths.map((path) => [pathKey(path), 'mine' as ConflictChoice])),
  )
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const strings = useStrings()
  const t = translator(strings)
  const actor = useActorLabel(conflict.theirs._updatedBy ? [conflict.theirs._updatedBy] : [])
  const rows: Difference[] = conflict.paths.map((path) => ({
    path,
    before: getAtPath(conflict.theirs, path),
    after: getAtPath(conflict.mine, path),
  }))
  const choose = (path: Path, choice: ConflictChoice) =>
    setChoices((previous) => new Map(previous).set(pathKey(path), choice))
  const settle = async (all?: ConflictChoice) => {
    setBusy(true)
    try {
      await session.resolveConflict((path) => all ?? choices.get(pathKey(path)) ?? 'mine')
      toast({ title: t('conflict.saved'), tone: 'ok' })
    } finally {
      setBusy(false)
    }
  }
  const count = rows.length
  const who = conflict.theirs._updatedBy ? actor(conflict.theirs._updatedBy) : t('conflict.someone')
  const theirsCount = rows.filter((row) => choices.get(pathKey(row.path)) === 'theirs').length

  useCommands(
    [
      {
        id: 'conflict:save',
        label: t('conflict.save'),
        group: t('conflict.group'),
        icon: icons.Check,
        run: () => void settle(),
      },
      {
        id: 'conflict:theirs',
        label: t('conflict.allTheirs'),
        group: t('conflict.group'),
        run: () => void settle('theirs'),
      },
      {
        id: 'conflict:mine',
        label: t('conflict.allMine'),
        group: t('conflict.group'),
        run: () => void settle('mine'),
      },
    ],
    String(conflict.theirs._rev ?? ''),
  )

  return (
    <section
      className="vs-conflict"
      data-testid="conflict"
      aria-label={t('conflict.label')}
      // Where focus goes when the form it was in gives way to this screen.
      data-focus-target
      tabIndex={-1}
    >
      <Banner tone="danger" title={t('conflict.title', { name: who, count })}>
        <p>
          {conflict.theirs._updatedAt
            ? `${t('conflict.savedAt', { time: formatTime(conflict.theirs._updatedAt, strings) })} `
            : ''}
          {t('conflict.explain', { count })}
        </p>
      </Banner>
      <Compare
        type={conflict.theirs._type}
        differences={rows}
        left={conflict.theirs}
        right={conflict.mine}
        leftLabel={t('conflict.theirs', { name: who })}
        rightLabel={t('conflict.mine')}
        choices={choices}
        onChoose={choose}
        disabled={busy}
      />
      <footer className="vs-conflict-actions">
        <Button variant="primary" disabled={busy} onClick={() => void settle()}>
          {t('conflict.save')}
        </Button>
        <Button disabled={busy} onClick={() => void settle('theirs')}>
          {t('conflict.allTheirs')}
        </Button>
        <Button disabled={busy} onClick={() => void settle('mine')}>
          {t('conflict.allMine')}
        </Button>
        <span className="vs-muted" aria-live="polite">
          {count === 1
            ? theirsCount
              ? t('conflict.keepingTheirs')
              : t('conflict.keepingMine')
            : t('conflict.keepingSplit', { theirs: theirsCount, mine: count - theirsCount })}
        </span>
      </footer>
    </section>
  )
}

/** "Today", "Yesterday" or the date, for the headings of the timeline. */
export function dayLabel(time: string, now = new Date(), strings: Strings = englishStrings): string {
  const t: Translate = translator(strings)
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return t('history.unknownDate')
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days === 0) return t('history.today')
  if (days === 1) return t('history.yesterday')
  return strings.date(date, { dateStyle: 'medium' })
}

/**
 * The History view: every write to the document, newest first and grouped
 * by day, and for the chosen one what changed against an earlier version,
 * with a way to restore it.
 *
 * Keyboard: the timeline is one Tab stop. Up and Down (and Home and End)
 * move between versions and choose them as they go.
 */
export function HistoryView({ id }: { id: string }) {
  const { api, capabilities, version, bump, navigate, permissions } = useStudio()
  const toast = useToast()
  const strings = useStrings()
  const t = translator(strings)
  const operation = (name: string) => operationLabel(name, t, strings.has)
  const when = (time: string | undefined) => formatTime(time, strings)
  const loaded = useLoad(async () => {
    const [history, working] = await Promise.all([
      api['documents.history']({ id, content: true, limit: 100 }),
      api['documents.get']({ id, perspective: 'draft' }),
    ])
    return { entries: timeline(history.entries as HistoryRow[]), working: working.document }
  }, [id, version])
  const entries = loaded.data?.entries ?? []
  const label = useActorLabel(entries.map((entry) => entry.actor))
  const withContent = entries.filter((entry) => entry.document)
  const [selected, setSelected] = useState<string>()
  // `undefined`: the version before the chosen one. `''`: an empty document.
  const [against, setAgainst] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const list = useRef<HTMLDivElement>(null)

  const current = selected ?? withContent[0]?.rev
  const index = entries.findIndex((entry) => entry.rev === current)
  const chosen = index >= 0 ? entries[index] : undefined
  const older = entries.slice(index + 1).find((entry) => entry.document)
  const base =
    against === undefined
      ? older
      : against === ''
        ? undefined
        : entries.find((entry) => entry.rev === against)
  const workingRev = loaded.data?.working?._rev
  const isCurrent = chosen?.rev === workingRev
  // Restoring is not offered to someone who may not restore (spec section 14).
  const mayRestore = permissions.has('documents.restore')
  const canRestore = mayRestore && Boolean(chosen?.document) && !isCurrent && !busy
  const describe = (entry: HistoryRow) =>
    t('history.entry', { operation: operation(entry.operation), time: when(entry.time) })

  const restore = async () => {
    if (!chosen?.document) return
    setConfirming(false)
    setBusy(true)
    setFailure(undefined)
    try {
      await api['documents.restore']({ id, rev: chosen.rev })
      bump()
      toast({
        title: capabilities.drafts ? t('history.restored.draft') : t('history.restored'),
        description: capabilities.drafts
          ? t('history.restored.draft.hint', { time: when(chosen.time) })
          : t('history.restored.hint', { time: when(chosen.time) }),
        tone: 'ok',
      })
      navigate(docRoute(id))
    } catch (error) {
      setFailure(toStudioError(error).message)
    } finally {
      setBusy(false)
    }
  }

  useCommands(
    canRestore && chosen
      ? [
          {
            id: 'history:restore',
            label: t('history.restore'),
            hint: describe(chosen),
            group: t('palette.group.document'),
            icon: icons.History,
            run: () => setConfirming(true),
          },
        ]
      : [],
    `${canRestore}:${chosen?.rev ?? ''}`,
  )

  if (loaded.error) return <Banner tone="danger">{loaded.error.message}</Banner>
  if (!loaded.data)
    return (
      <section className="vs-history" data-testid="history" aria-busy="true">
        <div className="vs-history-list">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} height="2.5rem" />
          ))}
        </div>
      </section>
    )
  if (entries.length === 0)
    return (
      <section className="vs-history vs-history-empty" data-testid="history">
        <EmptyState title={t('history.none')} icon={icons.History}>
          {t('history.none.hint')}
        </EmptyState>
      </section>
    )

  // Roving focus: one Tab stop for the whole timeline, arrows to move.
  const move = (event: KeyboardEvent) => {
    const at = withContent.findIndex((entry) => entry.rev === current)
    const next =
      event.key === 'ArrowDown'
        ? at + 1
        : event.key === 'ArrowUp'
          ? at - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? withContent.length - 1
              : undefined
    if (next === undefined) return
    event.preventDefault()
    const target = withContent[Math.max(0, Math.min(withContent.length - 1, next))]
    if (!target) return
    setSelected(target.rev)
    setAgainst(undefined)
    list.current?.querySelector<HTMLElement>(`[data-rev="${CSS.escape(target.rev)}"]`)?.focus()
  }

  const days: Array<{ day: string; entries: HistoryRow[] }> = []
  for (const entry of entries) {
    const day = dayLabel(entry.time, new Date(), strings)
    const last = days[days.length - 1]
    if (last?.day === day) last.entries.push(entry)
    else days.push({ day, entries: [entry] })
  }

  const differences = chosen?.document ? diffDocuments(base?.document ?? {}, chosen.document) : []
  const againstOptions = [
    { value: '', label: t('history.against.empty') },
    ...withContent
      .filter((entry) => entry.rev !== chosen?.rev)
      .map((entry) => ({
        value: entry.rev,
        label: t('history.entry.by', {
          operation: operation(entry.operation),
          name: label(entry.actor),
          time: when(entry.time),
        }),
      })),
  ]

  return (
    <section className="vs-history" data-testid="history">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move focus between the rows inside */}
      <div className="vs-history-list" ref={list} onKeyDown={move}>
        {days.map((group) => (
          <div key={group.day} className="vs-history-day">
            <h3 className="vs-history-day-title">{group.day}</h3>
            <ol className="vs-rows vs-timeline" aria-label={t('history.versions', { day: group.day })}>
              {group.entries.map((entry) => {
                const who = label(entry.actor)
                return (
                  <li key={`${entry.rev}:${entry.operation}:${entry.time}`}>
                    <ListRow
                      className="vs-timeline-entry"
                      data-rev={entry.rev}
                      selected={entry.rev === current}
                      // A write that kept no content cannot be chosen, so it is a plain row.
                      {...(entry.document
                        ? {
                            tabIndex: entry.rev === current ? 0 : -1,
                            onSelect: () => {
                              setSelected(entry.rev)
                              setAgainst(undefined)
                            },
                          }
                        : { 'aria-disabled': true })}
                      leading={
                        <span aria-hidden="true">
                          <Avatar name={who} size={20} />
                        </span>
                      }
                      title={operation(entry.operation)}
                      meta={
                        <>
                          <span data-testid="actor">{who}</span>
                          {' · '}
                          <time dateTime={entry.time}>
                            {strings.date(entry.time, { timeStyle: 'short' })}
                          </time>
                          {entry.document ? '' : ` · ${t('history.noContent')}`}
                        </>
                      }
                      trailing={entry.rev === workingRev ? <Badge>{t('history.current')}</Badge> : undefined}
                    />
                  </li>
                )
              })}
            </ol>
          </div>
        ))}
      </div>
      <div className="vs-history-detail">
        {failure ? <Banner tone="danger">{failure}</Banner> : null}
        {chosen?.document ? (
          <>
            <header className="vs-history-head">
              <div className="vs-history-title">
                <strong>{operation(chosen.operation)}</strong>{' '}
                <span className="vs-muted">
                  {t('history.byAt', { name: label(chosen.actor), time: when(chosen.time) })}
                </span>
              </div>
              {mayRestore ? (
                <Button
                  variant="primary"
                  icon={icons.History}
                  disabled={!canRestore}
                  title={isCurrent ? t('history.isCurrent') : undefined}
                  onClick={() => setConfirming(true)}
                >
                  {t('history.restore')}
                </Button>
              ) : null}
            </header>
            <div className="vs-history-tools">
              <span className="vs-muted">{t('history.against')}</span>
              <Select
                aria-label={t('history.against')}
                className="vs-history-against"
                value={base?.rev ?? ''}
                options={againstOptions}
                onChange={(next) => setAgainst(next ?? '')}
              />
              <span className="vs-muted vs-history-count">
                {t('history.changed', { count: differences.length })}
              </span>
            </div>
            <Compare
              type={chosen.document._type}
              differences={differences}
              left={base?.document}
              right={chosen.document}
              leftLabel={base ? describe(base) : t('history.before')}
              rightLabel={describe(chosen)}
            />
          </>
        ) : (
          <EmptyState title={t('history.choose')}>{t('history.choose.hint')}</EmptyState>
        )}
      </div>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        size="sm"
        title={t('history.restore.title')}
        description={
          capabilities.drafts
            ? t('history.restore.draft', { time: when(chosen?.time) })
            : t('history.restore.live', { time: when(chosen?.time) })
        }
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" onClick={() => void restore()}>
              {t('history.restore.confirm')}
            </Button>
          </>
        }
      />
    </section>
  )
}
