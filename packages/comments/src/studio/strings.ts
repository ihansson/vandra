/**
 * The words of comments in the Studio, in English. A Studio translates them
 * under the same keys; outside a Studio the English shows.
 */
import { type Strings, useStrings } from '@vandracms/ui'

export const COMMENTS_ENGLISH = {
  'comments.view': 'Comments',
  'comments.heading': 'Comments',
  'comments.new': 'New comment',
  'comments.on': 'On',
  'comments.on.document': 'The whole document',
  'comments.on.item': 'item {number}',
  'comments.write': 'Write a comment',
  'comments.write.help': 'Type @ to mention someone who worked on this document.',
  'comments.writeReply': 'Reply',
  'comments.send': 'Comment',
  'comments.sendReply': 'Reply',
  'comments.save': 'Save',
  'comments.cancel': 'Cancel',
  'comments.reply': 'Reply',
  'comments.edit': 'Edit',
  'comments.editNamed': 'Edit your comment of {when}',
  'comments.edited': 'edited',
  'comments.resolve': 'Resolve',
  'comments.reopen': 'Reopen',
  'comments.resolvedBy': 'Resolved by {name} {when}',
  'comments.thread.document': 'On the document',
  'comments.thread.field': 'On {field}',
  'comments.goToField': 'Show in form',
  'comments.thread.detached': 'Field removed',
  'comments.thread.detached.hint': 'The field this thread was about is no longer in the document.',
  'comments.thread.messages': { one: '{count} message', other: '{count} messages' },
  'comments.open': 'Open',
  'comments.resolved': 'Resolved',
  'comments.showResolved': { one: 'Show {count} resolved thread', other: 'Show {count} resolved threads' },
  'comments.hideResolved': 'Hide resolved threads',
  'comments.empty': 'No comments yet',
  'comments.empty.hint':
    'Comments are notes for the people working on this document. They are never published.',
  'comments.reading': 'Reading comments…',
  'comments.readFailed': 'Comments could not be read',
  'comments.failed': 'That did not work',
  'comments.badge': { one: '{count} comment', other: '{count} comments' },
  'comments.badge.label': { one: '{count} open comment thread', other: '{count} open comment threads' },
  'comments.marker': { one: '{count} comment on {field}', other: '{count} comments on {field}' },
  'comments.mention.list': 'People to mention',
  'comments.mention.none': 'Nobody by that name worked on this document.',
  'comments.mention.count': { one: '{count} person to mention', other: '{count} people to mention' },
  'comments.you': 'You',
  'comments.unknown': 'Someone',
} as const

export type CommentsStringKey = keyof typeof COMMENTS_ENGLISH

/** Words a message by its key. */
export type Say = (key: CommentsStringKey, values?: Record<string, string | number>) => string

/** The Studio's strings in its locale, with this plugin's English under them. */
export function useCommentsStrings(): { say: Say; strings: Strings } {
  const strings = useStrings(COMMENTS_ENGLISH)
  return { say: strings.t, strings }
}

/** A time as the Studio's locale writes it: "15 Jan, 09:00", with the year when it is not this one. */
export function formatWhen(at: string, strings: Strings, now = new Date()): string {
  const thisYear = new Date(at).getFullYear() === now.getFullYear()
  return strings.date(at, {
    month: 'short',
    day: 'numeric',
    ...(thisYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}
