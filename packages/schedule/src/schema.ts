/**
 * The schema half of `@vandracms/schedule`: the document type that holds
 * schedules. The plugin needs it, since a schedule has to outlive the
 * process that took it:
 *
 * ```ts
 * import { scheduleSchema } from '@vandracms/schedule/schema'
 * export default defineSchema({ types: [...], plugins: [scheduleSchema()] })
 * ```
 *
 * Only the plugin reads and writes these documents, so they do not appear in
 * the Studio's lists, in queries or in tool lists. `schedule.list` shows them.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'schedule'
export const PREFIX = 'schedule'
export const ENTRY_TYPE = 'schedule.entry'
/** The line the startup error asks for when the schema half is missing. */
export const SCHEMA_IMPORT = "import { scheduleSchema } from '@vandracms/schedule/schema'"

export const SCHEDULE_ACTIONS = ['publish', 'unpublish'] as const
export type ScheduleAction = (typeof SCHEDULE_ACTIONS)[number]

export const SCHEDULE_STATUSES = ['scheduled', 'done', 'failed'] as const
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number]

const entryType = defineType({
  name: ENTRY_TYPE,
  description:
    'One scheduled publish or unpublish of one or more documents, waiting, done or failed. It runs as the person who scheduled it.',
  fields: {
    action: f.enum(SCHEDULE_ACTIONS).required(),
    documents: f.array(f.string()).required().describe('The ids, published or unpublished together.'),
    at: f.datetime().required().describe('When it is due.'),
    status: f.enum(SCHEDULE_STATUSES).required(),
    actor: f.json().required().describe('Who scheduled it, as their request carried them.'),
    attempts: f.number().required(),
    leaseUntil: f.datetime().describe('While a run is carrying it out, when that run gives it up.'),
    lastAttemptAt: f.datetime(),
    lastError: f.string(),
    errorCode: f.string(),
    doneAt: f.datetime(),
  },
})

export function scheduleSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [entryType] })
}
