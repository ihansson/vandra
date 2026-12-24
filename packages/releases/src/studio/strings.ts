/**
 * The words of releases in the Studio, in English. A Studio translates them
 * under the same keys; outside a Studio the English shows.
 */
import { type Strings, useStrings } from '@vandracms/ui'

export const RELEASES_ENGLISH = {
  'releases.tool': 'Releases',
  'releases.action': 'Add to release…',
  'releases.tool.intro':
    'A release is a group of drafts that is previewed together and published together, now or at a set time.',
  'releases.new': 'New release',
  'releases.create': 'Create release',
  'releases.field.title': 'Title',
  'releases.field.description': 'Description',
  'releases.field.description.help': 'What the release is for, for the people who work on it.',
  'releases.reading': 'Reading releases…',
  'releases.readFailed': 'Releases could not be read',
  'releases.empty': 'No releases yet',
  'releases.empty.hint': 'Start one here, or open a document and choose “Add to release…” from its actions.',
  'releases.current': 'Current',
  'releases.past': 'Published and archived',
  'releases.showPast': {
    one: 'Show {count} published or archived',
    other: 'Show {count} published or archived',
  },
  'releases.hidePast': 'Hide published and archived',
  'releases.column.title': 'Release',
  'releases.column.state': 'State',
  'releases.column.documents': 'Documents',
  'releases.column.when': 'Publishes',
  'releases.column.document': 'Document',
  'releases.column.type': 'Type',
  'releases.column.change': 'On publishing',
  'releases.column.actions': 'Actions',
  'releases.count': { zero: 'None', one: '{count} document', other: '{count} documents' },
  'releases.notScheduled': 'By hand',
  'releases.state.open': 'Open',
  'releases.state.scheduled': 'Scheduled',
  'releases.state.published': 'Published',
  'releases.state.archived': 'Archived',
  'releases.change.new': 'New',
  'releases.change.changed': 'Changed',
  'releases.change.unchanged': 'No changes',
  'releases.back': 'All releases',
  'releases.notFound': 'There is no such release',
  'releases.by': 'Started by {name}',
  'releases.publishesAt': 'Publishes {when}',
  'releases.publishedBy': 'Published {when} by {name}',
  'releases.archivedAt': 'Archived {when}',
  'releases.hidden': {
    one: 'It holds {count} document you cannot see, so it is not yours to publish.',
    other: 'It holds {count} documents you cannot see, so it is not yours to publish.',
  },
  'releases.documents': 'Documents',
  'releases.documents.empty': 'No documents yet',
  'releases.documents.empty.hint': 'Open a document and choose “Add to release…” from its actions.',
  'releases.remove': 'Take out',
  'releases.removeNamed': 'Take out {title}',
  'releases.removed': 'Taken out of {title}',
  'releases.preview': 'Preview',
  'releases.preview.title': 'Preview the release',
  'releases.preview.body':
    'This link shows the site as publishing the release would leave it: every draft in the release, and everything else as it is now. It opens the page of {title}.',
  'releases.preview.expires': 'The link stops working {when}.',
  'releases.preview.open': 'Open preview',
  'releases.preview.copy': 'Copy link',
  'releases.preview.copied': 'Link copied',
  'releases.publish': 'Publish…',
  'releases.publish.title': 'Publish the release',
  'releases.publish.checking': 'Checking every document…',
  'releases.publish.body': {
    one: 'This document is published now. It cannot be undone, but each document keeps its history.',
    other:
      'These {count} documents are published together, all or nothing. It cannot be undone, but each document keeps its history.',
  },
  'releases.publish.confirm': 'Publish now',
  'releases.publish.done': '{title} published',
  'releases.notReady.title': 'Not ready to publish',
  'releases.notReady.problems': 'Fix these first:',
  'releases.notReady.publishWith': {
    one: 'A document in the release references a draft that is not in it and has never been published:',
    other: 'Documents in the release reference drafts that are not in it and have never been published:',
  },
  'releases.notReady.add': { one: 'Add it to the release', other: 'Add them to the release' },
  'releases.schedule': 'Schedule…',
  'releases.reschedule': 'Change time…',
  'releases.unschedule': 'Unschedule',
  'releases.unscheduled': 'Schedule taken off',
  'releases.schedule.title': 'Schedule the release',
  'releases.schedule.when': 'When',
  'releases.schedule.help': 'In your time zone, {zone}.',
  'releases.schedule.note':
    'The drafts are published as they are then, so editing can go on until then. A release that could not be published now cannot be scheduled.',
  'releases.schedule.save': 'Schedule',
  'releases.schedule.pickTime': 'Pick a date and a time.',
  'releases.scheduled': 'Scheduled to publish {when}',
  'releases.schedule.failed': 'The scheduled publish failed',
  'releases.edit': 'Edit details…',
  'releases.edit.title': 'Release details',
  'releases.save': 'Save',
  'releases.saved': 'Release saved',
  'releases.archive': 'Archive…',
  'releases.archive.title': 'Archive the release?',
  'releases.archive.open':
    'The release is given up. Its documents keep their drafts and can be published on their own or put in another release.',
  'releases.archive.published': 'The release leaves the list of current releases.',
  'releases.archive.confirm': 'Archive',
  'releases.archived': '{title} archived',
  'releases.lastError': 'The last try to publish it failed',
  'releases.applied': {
    one: 'The store has no transactions, so {list} was published before it stopped.',
    other: 'The store has no transactions, so {list} were published before it stopped.',
  },
  'releases.cancel': 'Cancel',
  'releases.close': 'Close',
  'releases.dialog.title': 'Add to a release',
  'releases.dialog.in': 'This document is in {title}.',
  'releases.dialog.inScheduled': 'This document is in {title}, which publishes {when}.',
  'releases.dialog.alone':
    'It is published with the release. To publish it on its own, take it out of the release first.',
  'releases.dialog.open': 'Open release',
  'releases.dialog.removeFrom': 'Take out of release',
  'releases.dialog.which': 'Release',
  'releases.dialog.newOption': 'A new release',
  'releases.dialog.add': 'Add',
  'releases.dialog.none': 'There are no open releases. Name a new one.',
  'releases.added': 'Added to {title}',
  'releases.badge': 'In {title}',
  'releases.badge.scheduled': 'In {title}, publishes {when}',
  'releases.badge.label': 'In the release {title}',
  'releases.untitled': 'Untitled',
} as const

export type ReleasesStringKey = keyof typeof RELEASES_ENGLISH

/** Words a message by its key. */
export type Say = (key: ReleasesStringKey, values?: Record<string, string | number>) => string

/** The Studio's strings in its locale, with this plugin's English under them. */
export function useReleasesStrings(): { say: Say; strings: Strings } {
  const strings = useStrings(RELEASES_ENGLISH)
  return { say: strings.t, strings }
}

/** A time as the Studio's locale writes it: "Fri 15 Jan, 09:00", with the year when it is not this one. */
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
