/**
 * The Studio half of `@vandracms/schedule`: "Schedule…" in every document's
 * actions, a badge in the header while a document is scheduled, and a
 * "Scheduled" screen on the rail. Register it in the Studio config:
 *
 * ```ts
 * import { scheduleStudio } from '@vandracms/schedule/studio'
 * export default defineStudio({ plugins: [scheduleStudio()] })
 * ```
 *
 * It depends on React, `@vandracms/ui` and core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type StudioPlugin } from '@vandracms/core'
import { icons } from '@vandracms/ui'
import type { ComponentType } from 'react'
import { ScheduleAction } from './ScheduleAction.js'
import { ScheduleBadge } from './ScheduleBadge.js'
import { ScheduledTool } from './ScheduledTool.js'
import { SCHEDULE_ENGLISH } from './strings.js'

export type {
  ScheduleActionProps,
  ScheduleApi,
  ScheduleBadgeProps,
  ScheduledToolProps,
  ScheduleInfo,
  ScheduleResult,
} from './api.js'
export { fromLocalInput, toLocalInput, tomorrowMorning } from './api.js'
export { SCHEDULE_ENGLISH, type ScheduleStringKey } from './strings.js'
export { ScheduleAction, ScheduleBadge, ScheduledTool }

export interface ScheduleStudioOptions {
  /** The types that get the action and the badge. Every type when left out. */
  types?: readonly string[]
}

/** The Studio plugin: the Schedule action, its header badge and the Scheduled screen. */
export function scheduleStudio(options: ScheduleStudioOptions = {}): StudioPlugin<ComponentType<any>> {
  const types = options.types ? { types: options.types } : {}
  return defineStudioPlugin<ComponentType<any>>({
    name: 'schedule',
    actions: {
      schedule: {
        title: 'schedule.action',
        component: ScheduleAction,
        // Who may publish this document may schedule it. Unpublishing is offered inside when that is allowed too.
        permission: 'documents.publish',
        ...types,
      },
    },
    badges: { schedule: { component: ScheduleBadge, ...types } },
    tools: {
      scheduled: {
        title: 'schedule.tool',
        component: ScheduledTool,
        icon: icons.Calendar,
        permission: 'documents.readDrafts',
      },
    },
    strings: { en: SCHEDULE_ENGLISH },
  })
}
