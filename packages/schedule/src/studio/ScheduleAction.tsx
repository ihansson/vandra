/**
 * "Schedule…" in a document's actions: a dialog that sets when the
 * document is published or unpublished, shows what is already scheduled
 * for it, and cancels that. A schedule already waiting for the chosen
 * action is moved rather than doubled.
 */
import { Banner, Button, DateInput, Dialog, Field, Inline, RadioGroup, Stack } from '@vandracms/ui'
import { useEffect, useState } from 'react'
import type { ScheduleAction as Action } from '../schema.js'
import {
  cancelSchedule,
  fromLocalInput,
  listSchedules,
  problemOf,
  type ScheduleActionProps,
  type ScheduleInfo,
  type ScheduleResult,
  setSchedule,
  toLocalInput,
  tomorrowMorning,
} from './api.js'
import { formatWhen, timeZone, useScheduleStrings } from './strings.js'
import { STYLE } from './style.js'

export function ScheduleAction({ documentId, api, close, done }: ScheduleActionProps) {
  const { say, strings } = useScheduleStrings()
  const [waiting, setWaiting] = useState<ScheduleInfo[]>()
  const [mayUnpublish, setMayUnpublish] = useState(false)
  const [published, setPublished] = useState(false)
  const [hasDraft, setHasDraft] = useState(true)
  const [action, setAction] = useState<Action>('publish')
  const [when, setWhen] = useState(tomorrowMorning)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [notReady, setNotReady] = useState<ScheduleResult>()

  useEffect(() => {
    let live = true
    Promise.all([
      listSchedules(api, { documentId, status: 'scheduled' }),
      api['system.permissions']({ id: documentId }),
      api['documents.get']({ id: documentId, perspective: 'published' }),
      api['documents.get']({ id: documentId, perspective: 'draft' }),
    ]).then(
      ([schedules, permissions, copy, current]) => {
        if (!live) return
        const unpublishable = permissions.document?.operations['documents.unpublish'] === true
        const draft = (current.document as { _status?: string } | null)?._status === 'draft'
        setWaiting(schedules)
        setMayUnpublish(unpublishable)
        setPublished(copy.document !== null)
        setHasDraft(draft)
        const first = schedules.find((entry) => entry.action === 'publish') ?? schedules[0]
        if (first) {
          setAction(first.action)
          setWhen(toLocalInput(first.at))
        } else if (!draft && copy.document !== null && unpublishable) setAction('unpublish')
      },
      (error) => live && setProblem(problemOf(error)),
    )
    return () => {
      live = false
    }
  }, [api, documentId])

  const existing = waiting?.find((entry) => entry.action === action)
  // Unpublishing is offered for a document that is live, or will be.
  const canUnpublish = mayUnpublish && (published || waiting?.some((entry) => entry.action === 'publish'))
  const choose = (next: Action) => {
    setAction(next)
    const other = waiting?.find((entry) => entry.action === next)
    if (other) setWhen(toLocalInput(other.at))
    setProblem(undefined)
  }

  const save = async () => {
    const at = fromLocalInput(when)
    if (!at) {
      setProblem(say('schedule.pickTime'))
      return
    }
    setBusy(true)
    setProblem(undefined)
    try {
      const result = await setSchedule(api, action, {
        documents: existing?.documents ?? [documentId],
        at,
        ...(existing ? { id: existing.id } : {}),
      })
      if (!result.ready) setNotReady(result)
      else done(say(`schedule.scheduled.${action}`, { when: formatWhen(result.schedule.at, strings) }))
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (entry: ScheduleInfo) => {
    setBusy(true)
    setProblem(undefined)
    try {
      await cancelSchedule(api, entry.id)
      done(say('schedule.cancelled'))
    } catch (error) {
      setProblem(problemOf(error))
    } finally {
      setBusy(false)
    }
  }

  // Saved, but publishing would be refused as things stand: say so before closing.
  if (notReady)
    return (
      <Dialog
        open
        onOpenChange={(open) => !open && done()}
        title={say('schedule.title')}
        size="sm"
        actions={
          <Button variant="primary" onClick={() => done()}>
            {say('schedule.close')}
          </Button>
        }
      >
        <Banner tone="warn" title={say('schedule.notReady.title')} data-testid="schedule-not-ready">
          {say('schedule.notReady.body', { problem: notReady.problem ?? '' })}
        </Banner>
      </Dialog>
    )

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={say('schedule.title')}
      size="sm"
      actions={
        <>
          <Button onClick={close}>{say('schedule.close')}</Button>
          <Button variant="primary" busy={busy} disabled={!waiting} onClick={() => void save()}>
            {existing ? say('schedule.move') : say('schedule.save')}
          </Button>
        </>
      }
    >
      <style>{STYLE}</style>
      <Stack gap={4} className="vsch" data-testid="schedule-dialog">
        {waiting?.length ? (
          <section aria-label={say('schedule.waiting')}>
            <ul className="vsch-list">
              {waiting.map((entry) => {
                const what = say(`schedule.entry.${entry.action}`, { when: formatWhen(entry.at, strings) })
                return (
                  <li key={entry.id} className="vsch-row" data-schedule={entry.action}>
                    <Stack gap={1}>
                      <span>
                        {what}
                        {entry.documents.length > 1
                          ? ` ${say('schedule.entry.with', { count: entry.documents.length - 1 })}`
                          : ''}
                      </span>
                      <span className="vsch-muted">
                        {say('schedule.entry.by', { name: entry.by.name ?? entry.by.id })}
                      </span>
                    </Stack>
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={busy}
                      aria-label={say('schedule.cancelNamed', { what })}
                      onClick={() => void cancel(entry)}
                    >
                      {say('schedule.cancel')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}
        {canUnpublish ? (
          <Field label={say('schedule.what')}>
            <RadioGroup
              value={action}
              onChange={(next) => choose(next as Action)}
              options={[
                { value: 'publish', label: say('schedule.what.publish') },
                { value: 'unpublish', label: say('schedule.what.unpublish') },
              ]}
            />
          </Field>
        ) : null}
        <Field label={say('schedule.when')} help={say('schedule.when.help', { zone: timeZone() })}>
          <DateInput time value={when} onChange={setWhen} />
        </Field>
        <p className="vsch-muted">
          {action === 'publish' && !hasDraft && !existing
            ? say('schedule.note.nothingToPublish')
            : say(`schedule.note.${action}`)}
        </p>
        {problem ? (
          <Banner tone="danger">
            <Inline gap={2}>{problem}</Inline>
          </Banner>
        ) : null}
      </Stack>
    </Dialog>
  )
}
