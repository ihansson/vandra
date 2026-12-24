/** The parts of rich text support that need no library. Markdown is in `@vandracms/core/markdown`. */
export { MARKDOWN_BLOCK_NAMES, markdownBlocks, markdownRichTable, TABLE_ALIGNMENTS } from './blocks.js'
export { diffBlocks } from './diff.js'

/** How rich text fields travel in an operation's input and output. */
export type RichTextFormat = 'markdown'
