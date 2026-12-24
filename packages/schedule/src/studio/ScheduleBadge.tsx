/**
 * A few words beside the document's state in its header: when it is
 * scheduled to publish or unpublish, or that a scheduled one failed. It
 * draws nothing for a document with no schedule, or for someone who may
 * not read schedules.
 */
import { Badge, icons } from '@vandracms/ui'
import { useEffect, useState } from 'react'
import { listSchedules, type ScheduleBadgeProps, type ScheduleInfo } from './api.js'
import { formatWhen, useScheduleStrings } from './strings.js'

export function ScheduleBadge({ documentId, api, version }: ScheduleBadgeProps) {
  const { say, strings } = useScheduleStrings()
  const [schedules, setSchedules] = useState<ScheduleInfo[]>([])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` changes when the Studio wrote something, which is when to look again
  useEffect(() => {
    let live = true
    listSchedules(api, { documentId }).then(
      (found) => live && setSchedules(found),
      () => live && setSchedules([]),
    )
    return () => {
      live = false
    }
  }, [api, documentId, version])

  const waiting = schedules.filter((entry) => entry.status === 'scheduled')
  // A failure is shown while it is the latest schedule of its kind: one set after it, waiting or done, replaces it.
  const failed = schedules.filter(
    (entry) =>
      entry.status === 'failed' &&
      !schedules.some(
        (other) => other !== entry && other.action === entry.action && other.createdAt > entry.createdAt,
      ),
  )
  if (waiting.length === 0 && failed.length === 0) return null
  return (
    <>
      {waiting.map((entry) => {
        const when = formatWhen(entry.at, strings)
        return (
          <Badge
            key={entry.id}
            className="vsch-badge"
            data-testid="schedule-badge"
            data-schedule={entry.action}
            title={say('schedule.entry.by', { name: entry.by.name ?? entry.by.id })}
          >
            <icons.Calendar size={12} />
            {say(`schedule.entry.${entry.action}`, { when })}
          </Badge>
        )
      })}
      {failed.map((entry) => (
        <Badge
          key={entry.id}
          tone="danger"
          className="vsch-badge"
          data-testid="schedule-badge-failed"
          title={entry.lastError}
        >
          {say(`schedule.badge.failed.${entry.action}`)}
        </Badge>
      ))}
    </>
  )
}
