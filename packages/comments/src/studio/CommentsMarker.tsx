/**
 * The mark beside a field's label while the field has open threads: a small
 * button with their count, which opens the Comments view at them. A field
 * with none shows nothing; a comment on it is started from the view.
 */
import { Button, icons } from '@vandracms/ui'
import { pathKey } from '../text.js'
import type { CommentsMarkerProps } from './api.js'
import { requestField, useThreads } from './store.js'
import { useCommentsStrings } from './strings.js'

export function CommentsMarker({ documentId, path, label, api, navigate, version }: CommentsMarkerProps) {
  const { say } = useCommentsStrings()
  const { threads } = useThreads(api, documentId, version)
  const key = pathKey(path)
  const open = threads?.filter((thread) => !thread.resolved && pathKey(thread.field) === key).length ?? 0
  if (open === 0) return null
  return (
    <Button
      size="sm"
      variant="quiet"
      className="vsc-marker"
      data-testid="comments-marker"
      icon={icons.Comment}
      aria-label={say('comments.marker', { count: open, field: label })}
      onClick={() => {
        requestField(documentId, key)
        navigate(`/doc/${encodeURIComponent(documentId)}/view/comments`)
      }}
    >
      {open}
    </Button>
  )
}
