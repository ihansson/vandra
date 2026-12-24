/**
 * The Studio half of `@vandracms/releases`: "Add to release…" in every
 * document's actions, a badge in the header naming the release a document
 * is in, and a "Releases" screen on the rail. Register it in the Studio
 * config:
 *
 * ```ts
 * import { releasesStudio } from '@vandracms/releases/studio'
 * export default defineStudio({ plugins: [releasesStudio()] })
 * ```
 *
 * It depends on React, `@vandracms/ui` and core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type StudioPlugin } from '@vandracms/core'
import type { ComponentType } from 'react'
import { ReleaseIcon } from './icon.js'
import { ReleaseAction } from './ReleaseAction.js'
import { ReleaseBadge } from './ReleaseBadge.js'
import { ReleasesTool } from './ReleasesTool.js'
import { RELEASES_ENGLISH } from './strings.js'

export type {
  PreviewLink,
  ReleaseActionProps,
  ReleaseBadgeProps,
  ReleaseCheck,
  ReleaseDetail,
  ReleaseInfo,
  ReleasesApi,
  ReleasesToolProps,
} from './api.js'
export { RELEASES_ENGLISH, type ReleasesStringKey } from './strings.js'
export { ReleaseAction, ReleaseBadge, ReleaseIcon, ReleasesTool }

export interface ReleasesStudioOptions {
  /** The types that get the action and the badge. Every type when left out. */
  types?: readonly string[]
}

/** The Studio plugin: the "Add to release…" action, its header badge and the Releases screen. */
export function releasesStudio(options: ReleasesStudioOptions = {}): StudioPlugin<ComponentType<any>> {
  const types = options.types ? { types: options.types } : {}
  return defineStudioPlugin<ComponentType<any>>({
    name: 'releases',
    actions: {
      release: {
        title: 'releases.action',
        component: ReleaseAction,
        // Whoever may change a document may put it in a release or take it out.
        permission: 'documents.patch',
        ...types,
      },
    },
    badges: { release: { component: ReleaseBadge, ...types } },
    tools: {
      releases: {
        title: 'releases.tool',
        component: ReleasesTool,
        icon: ReleaseIcon,
        permission: 'documents.readDrafts',
      },
    },
    strings: { en: RELEASES_ENGLISH },
  })
}
