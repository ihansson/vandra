/**
 * The "Scheduled" screen on the rail: what will be published or unpublished
 * and when, soonest first, then what was done or failed, with the error. A
 * waiting schedule can be cancelled here and a finished one removed. Each
 * document opens in the editor.
 */
import type { SchemaManifest } from '@vandracms/core'
import { Badge, Banner, Button, DataTable, EmptyState, icons, Stack, type Tone } from '@vandracms/ui'
import { useCallback, useEffect, useState } from 'react'
import {
  cancelSchedule,
  listSchedules,
  problemOf,
  type ScheduleApi,
  type ScheduledToolProps,
  type ScheduleInfo,
} from './api.js'
import { formatWhen, type Say, useScheduleStrings } from './strings.js'
import { STYLE } from './style.js'

type Titles = Record<string, { title: string; missing: boolean }>

/** The words a document goes by: its first plain text field, as the Studio's lists mostly do. */
function titleOf(manifest: SchemaManifest, doc: Record<string, unknown>, say: Say): string {
  const type = manifest.types.find((entry) => entry.name === doc._type)
  const preferred = ['title', 'name', 'heading', 'label']
  const fields = Object.entries(type?.fields ?? {})
  const field =
    preferred.find((name) => type?.fields[name]?.kind === 'string') ??
    fields.find(([, field]) => field.kind === 'string')?.[0]
  const value = field ? doc[field] : undefined
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object') {
    const first = Object.values(value as Record<string, unknown>).find(
      (text) => typeof text === 'string' && text.trim(),
    )
    if (typeof first === 'string') return first
  }
  return say('schedule.untitled')
}

async function loadTitles(
  api: ScheduleApi,
  manifest: SchemaManifest,
  ids: string[],
  say: Say,
): Promise<Titles> {
  const titles: Titles = {}
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        const { document } = await api['documents.get']({ id, perspective: 'draft' })
        titles[id] = document
          ? { title: titleOf(manifest, document as Record<string, unknown>, say), missing: false }
          : { title: say('schedule.deleted', { id }), missing: true }
      } catch {
        titles[id] = { title: id, missing: false }
      }
    }),
  )
  return titles
}

const TONE: Record<ScheduleInfo['status'], Tone> = { scheduled: 'info', done: 'ok', failed: 'danger' }

export function ScheduledTool({ api, manifest, navigate }: ScheduledToolProps) {
  const { say, strings } = useScheduleStrings()
  const [schedules, setSchedules] = useState<ScheduleInfo[]>()
  const [titles, setTitles] = useState<Titles>({})
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState<string>()

  const load = useCallback(async () => {
    try {
      const found = await listSchedules(api)
      setSchedules(found)
      setTitles(
        await loadTitles(
          api,
          manifest,
          found.flatMap((entry) => entry.documents),
          say,
        ),
      )
    } catch (error) {
      setProblem(problemOf(error))
    }
  }, [api, manifest, say])

  useEffect(() => {
    void load()
  }, [load])

  const remove = async (entry: ScheduleInfo) => {
    setBusy(entry.id)
    setProblem(undefined)
    try {
      await cancelSchedule(api, entry.id)
      await load()
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(undefined)
    }
  }

  const what = (entry: ScheduleInfo) => say(`schedule.what.${entry.action}`)
  const table = (rows: ScheduleInfo[], label: string) => (
    <section aria-label={label}>
      <Stack gap={2}>
        <h2>{label}</h2>
        <DataTable
          rows={rows}
          rowKey={(entry) => entry.id}
          rowProps={(entry) => ({ 'data-schedule': entry.id })}
          columns={[
            {
              key: 'when',
              header: say('schedule.column.when'),
              rowHeader: true,
              cell: (entry) => <time dateTime={entry.at}>{formatWhen(entry.at, strings)}</time>,
            },
            { key: 'what', header: say('schedule.column.what'), cell: what },
            {
              key: 'documents',
              header: say('schedule.column.documents'),
              cell: (entry) => (
                <span className="vsch-docs">
                  {entry.documents.map((id) =>
                    titles[id]?.missing ? (
                      <span key={id} className="vsch-muted">
                        {titles[id]?.title}
                      </span>
                    ) : (
                      <button
                        key={id}
                        type="button"
                        className="vsch-link"
                        onClick={() => navigate(`/doc/${id}`)}
                      >
                        {titles[id]?.title ?? id}
                      </button>
                    ),
                  )}
                </span>
              ),
            },
            {
              key: 'by',
              header: say('schedule.column.by'),
              cell: (entry) => <span className="vsch-muted">{entry.by.name ?? entry.by.id}</span>,
            },
            {
              key: 'state',
              header: say('schedule.column.state'),
              cell: (entry) => (
                <Stack gap={1}>
                  <Badge tone={TONE[entry.status]} data-state={entry.status}>
                    {entry.status === 'scheduled'
                      ? entry.nextAttemptAt
                        ? say('schedule.state.retrying', { when: formatWhen(entry.nextAttemptAt, strings) })
                        : say('schedule.state.waiting')
                      : say(`schedule.state.${entry.status}`)}
                  </Badge>
                  {entry.lastError ? <span className="vsch-muted">{entry.lastError}</span> : null}
                </Stack>
              ),
            },
            {
              key: 'actions',
              header: <span className="vs-visually-hidden">{say('schedule.column.actions')}</span>,
              cell: (entry) => (
                <Button
                  size="sm"
                  variant={entry.status === 'scheduled' ? 'default' : 'quiet'}
                  busy={busy === entry.id}
                  aria-label={
                    entry.status === 'scheduled'
                      ? say('schedule.cancelNamed', { what: what(entry).toLowerCase() })
                      : say('schedule.removeNamed', { what: what(entry).toLowerCase() })
                  }
                  onClick={() => void remove(entry)}
                >
                  {entry.status === 'scheduled' ? say('schedule.cancel') : say('schedule.remove')}
                </Button>
              ),
            },
          ]}
        />
      </Stack>
    </section>
  )

  const upcoming = schedules?.filter((entry) => entry.status === 'scheduled') ?? []
  const recent = schedules?.filter((entry) => entry.status !== 'scheduled') ?? []
  return (
    <Stack gap={5} className="vsch" data-testid="scheduled-tool">
      <style>{STYLE}</style>
      <Stack gap={1}>
        <h1>{say('schedule.tool')}</h1>
        <p className="vsch-muted">{say('schedule.tool.runs')}</p>
      </Stack>
      {problem ? (
        <Banner tone="danger" title={say('schedule.readFailed')}>
          {problem}
        </Banner>
      ) : null}
      {!schedules ? (
        problem ? null : (
          <p className="vsch-muted">{say('schedule.reading')}</p>
        )
      ) : schedules.length === 0 ? (
        <EmptyState title={say('schedule.tool.empty')} icon={icons.Calendar}>
          {say('schedule.tool.empty.hint')}
        </EmptyState>
      ) : (
        <>
          {upcoming.length ? table(upcoming, say('schedule.tool.upcoming')) : null}
          {recent.length ? table(recent, say('schedule.tool.recent')) : null}
        </>
      )}
    </Stack>
  )
}
