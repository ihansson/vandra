/**
 * The schema half of `@vandracms/releases`: the document type that holds
 * releases. The plugin needs it, since a release has to be kept somewhere and
 * the site's own store is the one place every mode has:
 *
 * ```ts
 * import { releasesSchema } from '@vandracms/releases/schema'
 * export default defineSchema({ types: [...], plugins: [releasesSchema()] })
 * ```
 *
 * A release is a list of documents whose drafts are published together, not
 * content of its own. Only the plugin reads and writes these documents, so
 * they do not appear in the Studio's lists, in queries or in tool lists.
 * `releases.list` shows them.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'releases'
export const PREFIX = 'releases'
export const RELEASE_TYPE = 'releases.release'
/** The line the startup error asks for when the schema half is missing. */
export const SCHEMA_IMPORT = "import { releasesSchema } from '@vandracms/releases/schema'"

/** The states a release is stored in. A scheduled release is an open one with a time. */
export const STORED_STATES = ['open', 'published', 'archived'] as const
export type StoredState = (typeof STORED_STATES)[number]

/** The states callers see. */
export const RELEASE_STATES = ['open', 'scheduled', 'published', 'archived'] as const
export type ReleaseState = (typeof RELEASE_STATES)[number]

const releaseType = defineType({
  name: RELEASE_TYPE,
  description:
    'A named list of documents whose drafts are previewed together and published together, now or at a set time. A document is in at most one open release.',
  fields: {
    title: f.string().required(),
    description: f.string(),
    documents: f
      .array(f.string())
      .required()
      .describe('The ids of the documents, in the order they were added.'),
    state: f.enum(STORED_STATES).required(),
    publishAt: f.datetime().describe('When it is scheduled to publish.'),
    schedule: f.string().describe('The id of the @vandracms/schedule entry that publishes it.'),
    createdBy: f.string().required().describe('The actor id of who made it.'),
    createdByName: f.string(),
    publishedAt: f.datetime(),
    publishedBy: f.string(),
    publishedByName: f.string(),
    archivedAt: f.datetime(),
    lastError: f.string().describe('Why the last try to publish it failed.'),
    errorCode: f.string(),
    applied: f
      .array(f.string())
      .describe('On a store without transactions, the documents a failed publish had already published.'),
  },
})

export function releasesSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [releaseType] })
}
