/**
 * The count in the document's header: how many threads are open on it. It
 * draws nothing when none are, or for someone who may not read comments.
 */
import { Badge, icons } from '@vandracms/ui'
import type { CommentsBadgeProps } from './api.js'
import { useThreads } from './store.js'
import { useCommentsStrings } from './strings.js'

export function CommentsBadge({ documentId, api, version }: CommentsBadgeProps) {
  const { say } = useCommentsStrings()
  const { threads } = useThreads(api, documentId, version)
  const open = threads?.filter((thread) => !thread.resolved).length ?? 0
  if (open === 0) return null
  return (
    <Badge
      className="vsc-badge"
      data-testid="comments-badge"
      title={say('comments.badge.label', { count: open })}
    >
      <icons.Comment size={12} />
      {say('comments.badge', { count: open })}
    </Badge>
  )
}
