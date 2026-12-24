/**
 * `@vandracms/core/markdown`: rich text as Markdown. It is a separate entry so
 * that importing `@vandracms/core` for the schema builder or the client types
 * does not load the Markdown converter. Core's own operations load it the
 * first time a call asks for `richText: 'markdown'`.
 */
export {
  documentToMarkdown,
  type ExpandedSteps,
  expandMarkdownSteps,
  fieldsFromMarkdown,
} from './convert.js'
export {
  fromMarkdown,
  type MarkdownOptions,
  type MarkdownProblem,
  type MarkdownValue,
  markdownBlocksOf,
  normalizeMarkWhitespace,
  reconcileMarkdown,
  toMarkdown,
} from './markdown.js'
export { toPortableTextSchema, toPortableTextSchemaDefinition } from './schema.js'
