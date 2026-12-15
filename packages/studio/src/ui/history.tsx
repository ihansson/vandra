/**
 * The History view, the conflict screen, and the side-by-side comparison
 * both of them draw. Built on `@vandra/ui`: the timeline is a list of
 * `ListRow`s with roving focus, the comparison is a `DataTable`, and a
 * restore asks in a `Dialog` and answers with a toast.
 */
import { getAtPath, type Path } from '@vandra/core'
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
  useToast,
} from '@vandra/ui'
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
import { useCommands } from './commands.js'
import { formatTime, useLoad, useStudio } from './context.js'
import { docRoute } from './navigation.js'

/** Names for actor ids, filled in as `actors.resolve` answers. */
export function useActorLabel(ids: readonly string[]): (id: string) => string {
  const { actors, self } = useStudio()
  const [, setVersion] = useState(0)
  const key = [...new Set(ids)].sort().join('\n')
  useEffect(() => {
    let current = true
    void actors.resolve(key ? key.split('\n') : []).then(() => current && setVersion((n) => n + 1))
    return () => {
      current = false
    }
  }, [actors, key])
  return (id) => actorLabel(id, actors.profiles, self)
}

/** A value in a comparison cell. An absent value reads "Not set", quieter. */
function Value({ value }: { value: unknown }) {
  const text = describeValue(value)
  return text === '—' ? (
    <div className="vs-compare-value vs-compare-unset">Not set</div>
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
  if (differences.length === 0)
    return (
      <EmptyState title="No differences" icon={icons.Check}>
        The two versions are the same.
      </EmptyState>
    )
  const label = (difference: Difference) => pathLabel(manifest, type, difference.path, right ?? left)
  const side = (which: ConflictChoice, value: unknown, difference: Difference) => {
    const chosen = choices?.get(pathKey(difference.path)) === which
    const words = which === 'theirs' ? 'Keep theirs' : 'Keep mine'
    return (
      <div className="vs-compare-side" data-side={which}>
        <Value value={value} />
        {onChoose ? (
          <Button
            size="sm"
            variant={chosen ? 'default' : 'quiet'}
            {...(chosen ? { icon: icons.Check } : {})}
            aria-pressed={chosen}
            aria-label={`${words}: ${label(difference)}`}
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
    { key: 'field', header: 'Field', rowHeader: true, width: '22%', cell: label },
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
      toast({ title: 'Saved your choices', tone: 'ok' })
    } finally {
      setBusy(false)
    }
  }
  const one = rows.length === 1
  const who = conflict.theirs._updatedBy ? actor(conflict.theirs._updatedBy) : 'Someone else'
  const theirsCount = rows.filter((row) => choices.get(pathKey(row.path)) === 'theirs').length

  useCommands(
    [
      {
        id: 'conflict:save',
        label: 'Save these choices',
        group: 'Conflict',
        icon: icons.Check,
        run: () => void settle(),
      },
      {
        id: 'conflict:theirs',
        label: 'Keep all of theirs',
        group: 'Conflict',
        run: () => void settle('theirs'),
      },
      { id: 'conflict:mine', label: 'Keep all of mine', group: 'Conflict', run: () => void settle('mine') },
    ],
    String(conflict.theirs._rev ?? ''),
  )

  return (
    <section
      className="vs-conflict"
      data-testid="conflict"
      aria-label="Conflicting changes"
      // Where focus goes when the form it was in gives way to this screen.
      data-focus-target
      tabIndex={-1}
    >
      <Banner
        tone="danger"
        title={`${who} changed the same ${one ? 'field' : 'fields'} while you were editing`}
      >
        <p>
          {conflict.theirs._updatedAt ? `Saved ${formatTime(conflict.theirs._updatedAt)}. ` : ''}
          Your changes to other fields are kept. Choose which version of {one ? 'this field' : 'each field'}{' '}
          to keep; nothing is saved until you do.
        </p>
      </Banner>
      <Compare
        type={conflict.theirs._type}
        differences={rows}
        left={conflict.theirs}
        right={conflict.mine}
        leftLabel={`Their version (${who})`}
        rightLabel="Your version"
        choices={choices}
        onChoose={choose}
        disabled={busy}
      />
      <footer className="vs-conflict-actions">
        <Button variant="primary" disabled={busy} onClick={() => void settle()}>
          Save these choices
        </Button>
        <Button disabled={busy} onClick={() => void settle('theirs')}>
          Keep all of theirs
        </Button>
        <Button disabled={busy} onClick={() => void settle('mine')}>
          Keep all of mine
        </Button>
        <span className="vs-muted" aria-live="polite">
          {one
            ? theirsCount
              ? 'Keeping theirs'
              : 'Keeping yours'
            : `Keeping theirs for ${theirsCount}, yours for ${rows.length - theirsCount}`}
        </span>
      </footer>
    </section>
  )
}

/** "Today", "Yesterday" or the date, for the headings of the timeline. */
export function dayLabel(time: string, now = new Date()): string {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return 'Unknown date'
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}

const clock = (time: string) => {
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { timeStyle: 'short' })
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
  const { api, capabilities, version, bump, navigate } = useStudio()
  const toast = useToast()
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
  const canRestore = Boolean(chosen?.document) && !isCurrent && !busy
  const describe = (entry: HistoryRow) => `${operationLabel(entry.operation)}, ${formatTime(entry.time)}`

  const restore = async () => {
    if (!chosen?.document) return
    setConfirming(false)
    setBusy(true)
    setFailure(undefined)
    try {
      await api['documents.restore']({ id, rev: chosen.rev })
      bump()
      toast({
        title: capabilities.drafts ? 'Restored as a draft' : 'Restored',
        description: capabilities.drafts
          ? `The version from ${formatTime(chosen.time)} is the draft now. Publish it when it is ready.`
          : `The version from ${formatTime(chosen.time)} is the live document now.`,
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
            label: 'Restore this version',
            hint: describe(chosen),
            group: 'This document',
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
        <EmptyState title="No history yet" icon={icons.History}>
          Every save, publish and restore of this document is listed here.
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
    const day = dayLabel(entry.time)
    const last = days[days.length - 1]
    if (last?.day === day) last.entries.push(entry)
    else days.push({ day, entries: [entry] })
  }

  const differences = chosen?.document ? diffDocuments(base?.document ?? {}, chosen.document) : []
  const againstOptions = [
    { value: '', label: 'Nothing (an empty document)' },
    ...withContent
      .filter((entry) => entry.rev !== chosen?.rev)
      .map((entry) => ({
        value: entry.rev,
        label: `${operationLabel(entry.operation)} by ${label(entry.actor)}, ${formatTime(entry.time)}`,
      })),
  ]

  return (
    <section className="vs-history" data-testid="history">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move focus between the rows inside */}
      <div className="vs-history-list" ref={list} onKeyDown={move}>
        {days.map((group) => (
          <div key={group.day} className="vs-history-day">
            <h3 className="vs-history-day-title">{group.day}</h3>
            <ol className="vs-rows vs-timeline" aria-label={`Versions, ${group.day}`}>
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
                      title={operationLabel(entry.operation)}
                      meta={
                        <>
                          <span data-testid="actor">{who}</span>
                          {' · '}
                          <time dateTime={entry.time}>{clock(entry.time)}</time>
                          {entry.document ? '' : ' · no content kept'}
                        </>
                      }
                      trailing={entry.rev === workingRev ? <Badge>Current</Badge> : undefined}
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
                <strong>{operationLabel(chosen.operation)}</strong>{' '}
                <span className="vs-muted">
                  by {label(chosen.actor)}, {formatTime(chosen.time)}
                </span>
              </div>
              <Button
                variant="primary"
                icon={icons.History}
                disabled={!canRestore}
                title={isCurrent ? 'This is the current version.' : undefined}
                onClick={() => setConfirming(true)}
              >
                Restore this version
              </Button>
            </header>
            <div className="vs-history-tools">
              <span className="vs-muted">Compared with</span>
              <Select
                aria-label="Compared with"
                className="vs-history-against"
                value={base?.rev ?? ''}
                options={againstOptions}
                onChange={(next) => setAgainst(next ?? '')}
              />
              <span className="vs-muted vs-history-count">
                {differences.length === 0
                  ? 'No fields changed'
                  : `${differences.length} ${differences.length === 1 ? 'field' : 'fields'} changed`}
              </span>
            </div>
            <Compare
              type={chosen.document._type}
              differences={differences}
              left={base?.document}
              right={chosen.document}
              leftLabel={base ? describe(base) : 'Before'}
              rightLabel={describe(chosen)}
            />
          </>
        ) : (
          <EmptyState title="Choose a version">Choose a version to see what changed.</EmptyState>
        )}
      </div>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        size="sm"
        title="Restore this version?"
        description={
          capabilities.drafts
            ? `The version from ${formatTime(chosen?.time)} becomes the draft. Nothing is published until you publish it, and the current version stays in the history.`
            : `The version from ${formatTime(chosen?.time)} replaces the live document. The current version stays in the history.`
        }
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void restore()}>
              Restore
            </Button>
          </>
        }
      />
    </section>
  )
}
