/**
 * A few words beside the document's state in its header naming the release
 * the document is in, and when it publishes if it is scheduled. It draws
 * nothing for a document in no open release, or for someone who may not
 * read releases.
 */
import { Badge } from '@vandracms/ui'
import { useEffect, useState } from 'react'
import { type ReleaseBadgeProps, type ReleaseInfo, releaseOf } from './api.js'
import { ReleaseIcon } from './icon.js'
import { formatWhen, useReleasesStrings } from './strings.js'

export function ReleaseBadge({ documentId, api, version }: ReleaseBadgeProps) {
  const { say, strings } = useReleasesStrings()
  const [release, setRelease] = useState<ReleaseInfo>()

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` changes when the Studio wrote or heard of something, which is when to look again
  useEffect(() => {
    let live = true
    releaseOf(api, documentId).then(
      (found) => live && setRelease(found),
      () => live && setRelease(undefined),
    )
    return () => {
      live = false
    }
  }, [api, documentId, version])

  if (!release) return null
  return (
    <Badge
      className="vrel-badge"
      data-testid="release-badge"
      data-release={release.id}
      title={say('releases.badge.label', { title: release.title })}
    >
      <ReleaseIcon size={12} />
      {release.publishAt
        ? say('releases.badge.scheduled', {
            title: release.title,
            when: formatWhen(release.publishAt, strings),
          })
        : say('releases.badge', { title: release.title })}
    </Badge>
  )
}
