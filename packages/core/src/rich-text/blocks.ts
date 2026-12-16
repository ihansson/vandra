/**
 * Block definitions for the four things Markdown has its own syntax for and
 * Portable Text has no text block for: fenced code, images, tables and
 * horizontal rules. A rich text field that declares them reads and writes
 * that syntax with `richText: 'markdown'`. A field that does not declare
 * them refuses it.
 *
 * The Markdown mapping finds these blocks by name and shape (`markdown.ts`),
 * so a schema can also write its own, with more fields, under the same names.
 * Nothing here needs the Markdown converter.
 */
import { type AnyField, f, linkHref } from '../schema/fields.js'

/** The names the Markdown mapping looks for among a field's blocks. */
export const MARKDOWN_BLOCK_NAMES = {
  code: 'code',
  image: 'image',
  table: 'table',
  horizontalRule: 'horizontalRule',
} as const

/** How a table column is aligned. Markdown's "not said" is `none`. */
export const TABLE_ALIGNMENTS = ['none', 'left', 'center', 'right'] as const

/** A fenced code block. `language` is the word after the opening fence. */
const code = f.object(
  {
    language: f.string({ description: 'Such as ts, sh or json.' }),
    code: f.string().required(),
  },
  { description: 'A code sample, shown as written.' },
)

/** `![alt](src "title")` on a line of its own. `src` is a URL or a path. */
const image = f.object(
  {
    src: f.string({ description: 'A URL or a path.' }).required(),
    alt: f.string({ description: 'What the image shows, for people who cannot see it.' }),
    title: f.string(),
  },
  { description: 'An image by its address.' },
)

/** `---` on a line of its own. It has no fields. */
const horizontalRule = f.object({}, { description: 'A line between two parts of the text.' })

/**
 * A table whose cells are plain text. The first row is the header. In a
 * cell, text between backticks is code, and nothing else is formatted.
 * Markdown with bold text or a link in a cell is refused for this table.
 * `markdownRichTable` takes them.
 */
const table = f.object(
  {
    rows: f.array(f.object({ cells: f.array(f.string()) })).required(),
    alignment: f.array(f.enum(TABLE_ALIGNMENTS)),
  },
  { description: 'A table. The first row is the header.' },
)

/** What a rich table cell holds unless `markdownRichTable` is given something else. */
const defaultCell = f.richText({
  styles: ['normal'],
  lists: [],
  annotations: { link: f.object({ href: f.string().required().validate(linkHref()) }) },
})

/**
 * A table whose cells are rich text, in the shape the Portable Text table
 * tools use: `rows` of `row` objects, each with `cells` of `cell` objects,
 * each with a rich text `value`. The first `headerRows` rows are the header.
 * Markdown can write one header row and one paragraph of text per cell.
 *
 * `cell` is the rich text field of a cell. Text in a cell is read with the
 * outer field's decorators and annotations, so pass a cell field that allows
 * what the outer field allows if it goes beyond bold, italic and plain links.
 */
export function markdownRichTable<C extends AnyField = typeof defaultCell>(cell?: C) {
  return f.object(
    {
      headerRows: f.number(),
      alignment: f.array(f.enum(TABLE_ALIGNMENTS)),
      rows: f
        .array(
          f.union({
            row: f.object({
              cells: f.array(f.union({ cell: f.object({ value: (cell ?? defaultCell) as C }) })),
            }),
          }),
        )
        .required(),
    },
    { description: 'A table with formatted text in its cells.' },
  )
}

/**
 * Spread into a rich text field's `blocks` to give it code blocks, images,
 * tables and horizontal rules, in Markdown and in the Studio:
 *
 * ```ts
 * body: f.richText({ blocks: { ...markdownBlocks, callToAction: f.object({ ... }) } })
 * ```
 */
export const markdownBlocks = { code, image, table, horizontalRule }
