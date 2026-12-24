/**
 * The schema half of `@vandracms/comments`: the document type that holds a
 * thread of comments. The plugin needs it, since comments have to be kept
 * somewhere and the site's own store is the one place every mode has:
 *
 * ```ts
 * import { commentsSchema } from '@vandracms/comments/schema'
 * export default defineSchema({ types: [...], plugins: [commentsSchema()] })
 * ```
 *
 * Comments are notes about content, not content. Only the plugin reads and
 * writes these documents, so they do not appear in the Studio's lists, in
 * queries or in tool lists. `comments.list` shows the threads of a document
 * to whoever may read its draft.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'comments'
export const PREFIX = 'comments'
export const THREAD_TYPE = 'comments.thread'
/** The line the startup error asks for when the schema half is missing. */
export const SCHEMA_IMPORT = "import { commentsSchema } from '@vandracms/comments/schema'"

const threadType = defineType({
  name: THREAD_TYPE,
  description:
    'A thread of comments on a document, or on one field of it: messages, each with its author, time and text, and whether the thread is resolved.',
  fields: {
    document: f.string().required().describe('The id of the document the thread is about.'),
    documentType: f.string().describe('Its type when the thread was started.'),
    field: f
      .json()
      .describe(
        'The field the thread is about, as a path with { _key } for an item of a list. Left out for the whole document.',
      ),
    messages: f
      .array(
        f.object({
          author: f.string().required().describe('The actor id of who wrote it.'),
          authorName: f.string().describe('Their name when they wrote it.'),
          at: f.datetime().required(),
          text: f.string().required().describe('Plain text. A mention is written <@actor id>.'),
          mentions: f.array(f.string()).describe('The actor ids the text mentions.'),
          editedAt: f.datetime(),
        }),
      )
      .required(),
    resolved: f.boolean().required(),
    resolvedBy: f.string(),
    resolvedByName: f.string(),
    resolvedAt: f.datetime(),
  },
})

export function commentsSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [threadType] })
}
