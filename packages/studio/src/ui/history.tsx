/** The history screen, and the side-by-side comparison it shares with the conflict screen. */
import { getAtPath, type Path } from '@vandra/core'
import { useEffect, useState } from 'react'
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
import { documentTitle, pathKey } from '../model.js'
import type { ConflictChoice, DocumentSession, SessionConflict } from '../session.js'
import { formatTime, useLoad, useStudio } from './context.js'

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
}

/** Two versions side by side, one row per field that differs. */
export function Compare({
  type,
  differences,
  left,
  right,
  leftLabel,
  rightLabel,
  choices,
  onChoose,
}: CompareProps) {
  const { manifest } = useStudio()
  if (differences.length === 0) return <p className="vs-empty">The two versions are the same.</p>
  return (
    <table className="vs-compare" data-testid="compare">
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">{leftLabel}</th>
          <th scope="col">{rightLabel}</th>
        </tr>
      </thead>
      <tbody>
        {differences.map((difference) => {
          const key = pathKey(difference.path)
          const label = pathLabel(manifest, type, difference.path, right ?? left)
          const choice = choices?.get(key)
          const side = (which: ConflictChoice, value: unknown) => (
            <td className={choice === which ? 'vs-compare-chosen' : undefined} data-side={which}>
              <div className="vs-compare-value">{describeValue(value)}</div>
              {onChoose ? (
                <label className="vs-row vs-muted">
                  <input
                    type="radio"
                    name={`choice-${key}`}
                    checked={choice === which}
                    onChange={() => onChoose(difference.path, which)}
                  />
                  {which === 'theirs' ? 'Keep theirs' : 'Keep mine'}
                </label>
              ) : null}
            </td>
          )
          return (
            <tr key={key} data-path={key}>
              <th scope="row">{label}</th>
              {onChoose ? side('theirs', difference.before) : <td>{describeValue(difference.before)}</td>}
              {onChoose ? side('mine', difference.after) : <td>{describeValue(difference.after)}</td>}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * A save was refused because someone else changed the same fields. Shows
 * their version and this editor's side by side for each of those fields, and
 * lets the person keep either, field by field.
 */
export function ConflictPanel({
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
  const actor = useActorLabel([conflict.theirs._updatedBy])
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
    } finally {
      setBusy(false)
    }
  }
  const who = conflict.theirs._updatedBy ? actor(conflict.theirs._updatedBy) : 'Someone else'
  return (
    <section className="vs-banner vs-banner-danger vs-conflict" role="alert" data-testid="conflict">
      <p>
        <strong>{who}</strong> changed the same {rows.length === 1 ? 'field' : 'fields'} while you were
        editing
        {conflict.theirs._updatedAt ? `, ${formatTime(conflict.theirs._updatedAt)}` : ''}. Your other changes
        are kept. Choose which version of {rows.length === 1 ? 'this field' : 'each field'} to keep.
      </p>
      <Compare
        type={conflict.theirs._type}
        differences={rows}
        left={conflict.theirs}
        right={conflict.mine}
        leftLabel="Their version"
        rightLabel="Your version"
        choices={choices}
        onChoose={choose}
      />
      <div className="vs-actions">
        <button
          type="button"
          className="vs-button vs-button-primary"
          disabled={busy}
          onClick={() => void settle()}
        >
          Save these choices
        </button>
        <button type="button" className="vs-button" disabled={busy} onClick={() => void settle('theirs')}>
          Keep all of theirs
        </button>
        <button type="button" className="vs-button" disabled={busy} onClick={() => void settle('mine')}>
          Keep all of mine
        </button>
      </div>
    </section>
  )
}

type Entry = HistoryRow

/** Every write to one document, newest first, with a comparison between any two and restore. */
/** `embedded` when drawn as the History view under the document's own header. */
export function HistoryScreen({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const { api, manifest, capabilities, version, bump, navigate } = useStudio()
  const loaded = useLoad(async () => {
    const [history, working] = await Promise.all([
      api['documents.history']({ id, content: true, limit: 100 }),
      api['documents.get']({ id, perspective: 'draft' }),
    ])
    return { entries: timeline(history.entries as Entry[]), working: working.document }
  }, [id, version])
  const entries = loaded.data?.entries ?? []
  const label = useActorLabel(entries.map((entry) => entry.actor))
  const withContent = entries.filter((entry) => entry.document)
  const [selected, setSelected] = useState<string>()
  const [against, setAgainst] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()

  if (loaded.loading && !loaded.data) return <p className="vs-empty">Loading…</p>
  if (loaded.error) return <p className="vs-issues">{loaded.error.message}</p>

  const current = selected ?? withContent[0]?.rev
  const index = entries.findIndex((entry) => entry.rev === current)
  const chosen = entries[index]
  // By default, compared with the version before it.
  const older = entries.slice(index + 1).find((entry) => entry.document)
  const base = against === undefined ? older : entries.find((entry) => entry.rev === against)
  const title = documentTitle(manifest, loaded.data?.working ?? withContent[0]?.document ?? null)
  const isCurrent = chosen?.rev === loaded.data?.working?._rev

  const restore = async () => {
    if (!chosen?.document) return
    const live = !capabilities.drafts
    if (
      !window.confirm(
        live
          ? 'Restore this version? It replaces the live document. The current version stays in the history.'
          : 'Restore this version as a draft? Nothing is published until you publish it, and the current version stays in the history.',
      )
    )
      return
    setBusy(true)
    setFailure(undefined)
    try {
      await api['documents.restore']({ id, rev: chosen.rev })
      bump()
      navigate(`/doc/${id}`)
    } catch (error) {
      setFailure(toStudioError(error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="vs-history" data-testid="history">
      <header className="vs-editor-head">
        {embedded ? (
          <p className="vs-muted">Choose a version to see what changed, and restore it if you need to.</p>
        ) : (
          <div>
            <p className="vs-muted">
              <a href={`#/doc/${id}`}>← Back to the document</a>
            </p>
            <h1>History of {title}</h1>
          </div>
        )}
        <div className="vs-actions">
          <button
            type="button"
            className="vs-button vs-button-primary"
            disabled={busy || !chosen?.document || isCurrent}
            title={isCurrent ? 'This is the current version.' : undefined}
            onClick={() => void restore()}
          >
            Restore this version
          </button>
        </div>
      </header>
      {failure ? (
        <div className="vs-banner vs-banner-danger" role="alert">
          <p>{failure}</p>
        </div>
      ) : null}
      {entries.length === 0 ? (
        <p className="vs-empty">Nothing has been recorded for this document yet.</p>
      ) : (
        <div className="vs-history-body">
          <ol className="vs-timeline" aria-label="Revisions">
            {entries.map((entry) => (
              <li key={`${entry.rev}:${entry.operation}:${entry.time}`}>
                <button
                  type="button"
                  className="vs-timeline-entry"
                  aria-current={entry.rev === current ? 'true' : undefined}
                  disabled={!entry.document}
                  onClick={() => {
                    setSelected(entry.rev)
                    setAgainst(undefined)
                  }}
                >
                  <span className="vs-timeline-what">
                    {operationLabel(entry.operation)}
                    {entry.rev === loaded.data?.working?._rev ? ' · current' : ''}
                  </span>
                  <span className="vs-timeline-who" data-testid="actor">
                    {label(entry.actor)}
                  </span>
                  <span className="vs-muted">{formatTime(entry.time)}</span>
                  {!entry.document ? <span className="vs-muted">No content kept</span> : null}
                </button>
              </li>
            ))}
          </ol>
          <div className="vs-history-detail">
            {chosen?.document ? (
              <>
                <p className="vs-row">
                  <label className="vs-muted" htmlFor="vs-history-against">
                    Compared with
                  </label>
                  <select
                    id="vs-history-against"
                    className="vs-input vs-input-auto"
                    value={base?.rev ?? ''}
                    onChange={(event) => setAgainst(event.target.value)}
                  >
                    <option value="">Nothing (the first version)</option>
                    {withContent
                      .filter((entry) => entry.rev !== chosen.rev)
                      .map((entry) => (
                        <option key={entry.rev} value={entry.rev}>
                          {operationLabel(entry.operation)} by {label(entry.actor)}, {formatTime(entry.time)}
                        </option>
                      ))}
                  </select>
                </p>
                <Compare
                  type={chosen.document._type}
                  differences={diffDocuments(base?.document ?? {}, chosen.document)}
                  left={base?.document}
                  right={chosen.document}
                  leftLabel={base ? `${operationLabel(base.operation)}, ${formatTime(base.time)}` : 'Before'}
                  rightLabel={`${operationLabel(chosen.operation)}, ${formatTime(chosen.time)}`}
                />
              </>
            ) : (
              <p className="vs-empty">Choose a version to see what changed.</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
