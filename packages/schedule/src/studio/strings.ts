/**
 * The words of scheduled publishing in the Studio, in English. A Studio
 * translates them under the same keys; outside a Studio the English shows.
 */
import { type Strings, useStrings } from '@vandracms/ui'

export const SCHEDULE_ENGLISH = {
  'schedule.action': 'Schedule…',
  'schedule.title': 'Schedule',
  'schedule.tool': 'Scheduled',
  'schedule.what': 'What happens',
  'schedule.what.publish': 'Publish',
  'schedule.what.unpublish': 'Unpublish',
  'schedule.when': 'When',
  'schedule.when.help': 'In your time zone, {zone}.',
  'schedule.note.publish': 'The draft is published as it is then, so editing can go on until then.',
  'schedule.note.nothingToPublish': 'Nothing is waiting to be published: the document has no changes.',
  'schedule.note.unpublish': 'It comes off the live site then. Nothing is lost: it stays as a draft.',
  'schedule.save': 'Schedule',
  'schedule.move': 'Change time',
  'schedule.cancel': 'Cancel schedule',
  'schedule.cancelNamed': 'Cancel the schedule to {what}',
  'schedule.close': 'Close',
  'schedule.waiting': 'Already scheduled',
  'schedule.entry.publish': 'Publishes {when}',
  'schedule.entry.unpublish': 'Unpublishes {when}',
  'schedule.entry.by': 'Set by {name}',
  'schedule.entry.with': { one: 'with {count} other document', other: 'with {count} other documents' },
  'schedule.badge.failed.publish': 'Scheduled publish failed',
  'schedule.badge.failed.unpublish': 'Scheduled unpublish failed',
  'schedule.scheduled.publish': 'Scheduled to publish {when}',
  'schedule.scheduled.unpublish': 'Scheduled to unpublish {when}',
  'schedule.cancelled': 'Schedule cancelled',
  'schedule.notReady.title': 'Scheduled, but it could not be published as it stands',
  'schedule.notReady.body': '{problem} Fix this before then, or it will not be published.',
  'schedule.pickTime': 'Pick a date and a time.',
  'schedule.reading': 'Reading schedules…',
  'schedule.readFailed': 'Schedules could not be read',
  'schedule.tool.upcoming': 'Upcoming',
  'schedule.tool.recent': 'Done and failed',
  'schedule.tool.empty': 'Nothing is scheduled',
  'schedule.tool.empty.hint':
    'Open a document and choose “Schedule…” from its actions to publish or unpublish it at a later time.',
  'schedule.tool.runs':
    'Schedules are carried out by the server’s timer, or by a cron that calls schedule.run where the server does not keep running.',
  'schedule.column.when': 'When',
  'schedule.column.what': 'What',
  'schedule.column.documents': 'Documents',
  'schedule.column.by': 'Set by',
  'schedule.column.state': 'State',
  'schedule.column.actions': 'Actions',
  'schedule.state.waiting': 'Waiting',
  'schedule.state.retrying': 'Trying again {when}',
  'schedule.state.done': 'Done',
  'schedule.state.failed': 'Failed',
  'schedule.remove': 'Remove',
  'schedule.removeNamed': 'Remove the schedule to {what} from the list',
  'schedule.deleted': '{id} (deleted)',
  'schedule.untitled': 'Untitled',
} as const

export type ScheduleStringKey = keyof typeof SCHEDULE_ENGLISH

/** Words a message by its key. */
export type Say = (key: ScheduleStringKey, values?: Record<string, string | number>) => string

/** The Studio's strings in its locale, with this plugin's English under them. */
export function useScheduleStrings(): { say: Say; strings: Strings } {
  const strings = useStrings(SCHEDULE_ENGLISH)
  return { say: strings.t, strings }
}

/** A time as the Studio's locale writes it: "15 Jan, 09:00", with the year when it is not this one. */
export function formatWhen(at: string, strings: Strings, now = new Date()): string {
  const thisYear = new Date(at).getFullYear() === now.getFullYear()
  return strings.date(at, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(thisYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** The time zone the browser writes times in, such as "Europe/Stockholm". */
export function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}
