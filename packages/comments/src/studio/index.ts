/**
 * The Studio half of `@vandracms/comments`: a Comments view beside History and
 * Used by, a count of open threads in the document's header, and a marker
 * beside every field that has open threads. Register it in the Studio
 * config:
 *
 * ```ts
 * import { commentsStudio } from '@vandracms/comments/studio'
 * export default defineStudio({ plugins: [commentsStudio()] })
 * ```
 *
 * It depends on React, `@vandracms/ui` and core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type StudioPlugin } from '@vandracms/core'
import type { ComponentType } from 'react'
import { CommentsBadge } from './CommentsBadge.js'
import { CommentsMarker } from './CommentsMarker.js'
import { CommentsView } from './CommentsView.js'
import { COMMENTS_ENGLISH } from './strings.js'

export type {
  CommentMessage,
  CommentsApi,
  CommentsBadgeProps,
  CommentsMarkerProps,
  CommentsViewProps,
  CommentThread,
  Person,
} from './api.js'
export { CommentText } from './CommentText.js'
export { Composer, type ComposerProps, toDisplay, toStored } from './Composer.js'
export { COMMENTS_ENGLISH, type CommentsStringKey } from './strings.js'
export { CommentsBadge, CommentsMarker, CommentsView }

export interface CommentsStudioOptions {
  /** The types that get comments in the Studio. Every type when left out. */
  types?: readonly string[]
}

/** The Studio plugin: the Comments view, its header count and the field markers. */
export function commentsStudio(options: CommentsStudioOptions = {}): StudioPlugin<ComponentType<any>> {
  const types = options.types ? { types: options.types } : {}
  return defineStudioPlugin<ComponentType<any>>({
    name: 'comments',
    views: { comments: { title: 'comments.view', component: CommentsView, ...types } },
    badges: { comments: { component: CommentsBadge, ...types } },
    markers: { comments: { component: CommentsMarker, ...types } },
    strings: { en: COMMENTS_ENGLISH },
  })
}
