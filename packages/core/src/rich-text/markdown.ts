/**
 * Markdown in and out for rich text (spec section 07), behind Vandra's own
 * interface. This file and `schema.ts` are the only ones in core that import
 * the Portable Text libraries.
 *
 * - `toMarkdown` serialises a stored value.
 * - `fromMarkdown` parses Markdown into a fresh value, for a field or a block
 *   that has nothing stored yet.
 * - `reconcileMarkdown` takes the stored value and edited Markdown, and
 *   returns a value in which every block the edit did not touch is the stored
 *   block itself, `_key` and all.
 */
import {
  applyMarkdownEdit,
  DefaultImageRenderer,
  DefaultTableRenderer,
  markdownToPortableText,
  portableTextToMarkdown,
  type ReconciliationReport,
} from '@portabletext/markdown'
import type { PortableText, PortableTextBlock, PortableTextSpan } from '../portable-text.js'
import { DEFAULT_RICH_TEXT_DECORATORS } from '../portable-text.js'
import type { AnyField, FieldDef } from '../schema/fields.js'
import { MARKDOWN_BLOCK_NAMES, type TABLE_ALIGNMENTS } from './blocks.js'
import { toPortableTextSchema } from './schema.js'

type Obj = Record<string, unknown>
type RichTextField = AnyField | Readonly<FieldDef>

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One reason a Markdown read or write is not faithful. */
export interface MarkdownProblem {
  /**
   * - `markdown`: something in the Markdown the field cannot hold
   * - `stored`: stored content Markdown cannot express, in a block the edit changes
   * - `identity`: block keys could not be kept, so the write would replace every block
   */
  kind: 'markdown' | 'stored' | 'identity'
  message: string
  /** The line in the Markdown, counted from 1, where one is known. */
  line?: number
  /** The `_key` of the stored block concerned. */
  block?: string
}

export interface MarkdownOptions {
  /** Makes `_key` values for new blocks, spans and annotations. */
  generateKey?: () => string
}

export interface MarkdownValue {
  value: PortableText
  /** Empty when the conversion is faithful. A caller that writes should refuse otherwise. */
  problems: MarkdownProblem[]
}

// ---------------------------------------------------------------------------
// Annotations
// ---------------------------------------------------------------------------

/**
 * Markdown has one annotation, the link. An annotation named `link` with an
 * `href` is written as an ordinary link. Every other annotation is written
 * as a link whose target names the annotation and whose title holds its
 * fields as JSON: `[text](annotation:internalLink '{"target":{"_ref":"home"}}')`.
 */
const ANNOTATION_SCHEME = 'annotation:'

/** Link titles decode backslash escapes and entities, so both are escaped. */
const escapeTitle = (json: string) => json.replace(/[\\'&]/g, '\\$&')

function annotationFields(def: Readonly<FieldDef>, name: string): Record<string, AnyField> {
  return (def.annotations?.[name]?.def.fields ?? {}) as Record<string, AnyField>
}

/** True when a `link` annotation can be written as an ordinary Markdown link. */
function plainLinkFields(def: Readonly<FieldDef>): { title: boolean } | undefined {
  if (!def.annotations || !Object.hasOwn(def.annotations, 'link')) return undefined
  const fields = annotationFields(def, 'link')
  if (fields.href?.def.kind !== 'string') return undefined
  return { title: fields.title?.def.kind === 'string' }
}

function converters(def: Readonly<FieldDef>, problems: MarkdownProblem[], generateKey?: () => string) {
  const names = Object.keys(def.annotations ?? {})
  const plain = plainLinkFields(def)

  const custom = (name: string, children: string, value: Obj | undefined) => {
    const { _type: _t, _key: _k, ...fields } = value ?? {}
    const json = JSON.stringify(fields)
    return `[${children}](${ANNOTATION_SCHEME}${name}${json === '{}' ? '' : ` '${escapeTitle(json)}'`})`
  }
  const marks: Record<string, (options: { children: string; value?: Obj }) => string> = {}
  for (const name of names) {
    marks[name] = ({ children, value }) => {
      if (name === 'link' && plain && value) {
        const extra = Object.keys(value).filter((key) => !['_type', '_key', 'href', 'title'].includes(key))
        const href = value.href
        // A link Markdown can write directly. Anything it would lose goes the long way.
        if (extra.length === 0 && typeof href === 'string' && /^[^\s<>()"']+$/.test(href)) {
          const title = typeof value.title === 'string' && value.title !== '' ? value.title : undefined
          return `[${children}](${href}${title === undefined ? '' : ` "${title.replace(/[\\"&]/g, '\\$&')}"`})`
        }
      }
      return custom(name, children, value)
    }
  }

  const link = ({
    context,
    value,
  }: {
    context: { keyGenerator: () => string }
    value: { href: string; title: string | undefined }
  }) => {
    const _key = context.keyGenerator()
    if (value.href.startsWith(ANNOTATION_SCHEME)) {
      const name = value.href.slice(ANNOTATION_SCHEME.length)
      if (!names.includes(name)) {
        problems.push({
          kind: 'markdown',
          message: `"${name}" is not an annotation this field allows. It allows: ${names.join(', ') || 'none'}.`,
        })
        return undefined
      }
      let fields: unknown = {}
      if (value.title !== undefined && value.title !== '') {
        try {
          fields = JSON.parse(value.title)
        } catch {
          fields = undefined
        }
      }
      if (!isObj(fields)) {
        problems.push({
          kind: 'markdown',
          message: `The "${name}" annotation needs its fields as a JSON object in the link title, such as [text](${ANNOTATION_SCHEME}${name} '{"field":"value"}').`,
        })
        return undefined
      }
      return { ...fields, _type: name, _key }
    }
    if (!plain) {
      problems.push({
        kind: 'markdown',
        message: `This field has no plain link annotation, so the link to ${value.href} cannot be kept.${
          names.length ? ` Write an annotation as [text](${ANNOTATION_SCHEME}${names[0]} '{...}').` : ''
        }`,
      })
      return undefined
    }
    if (value.title !== undefined && value.title !== '' && !plain.title)
      problems.push({
        kind: 'markdown',
        message: `The link to ${value.href} has a title, and this field's links have no "title" field.`,
      })
    return {
      _type: 'link',
      _key,
      href: value.href,
      ...(plain.title && value.title ? { title: value.title } : {}),
    }
  }

  const blocks = blockConverters(def, problems)
  return {
    serialize: { marks, types: blocks.serialize },
    deserialize: {
      marks: { link },
      types: blocks.deserialize,
      ...(generateKey ? { keyGenerator: generateKey } : {}),
    },
  }
}

// ---------------------------------------------------------------------------
// Code blocks, images, tables and horizontal rules
// ---------------------------------------------------------------------------

type Alignment = (typeof TABLE_ALIGNMENTS)[number]
type MatcherContext = { keyGenerator: () => string }

function blockFields(def: Readonly<FieldDef>, name: string): Record<string, AnyField> | undefined {
  return def.blocks && Object.hasOwn(def.blocks, name)
    ? ((def.blocks[name]!.def.fields ?? {}) as Record<string, AnyField>)
    : undefined
}

/**
 * The two table shapes the mapping knows (`blocks.ts`): `plain`, rows of
 * string cells, and `rich`, rows of `row` objects with `cell` objects that
 * hold rich text.
 */
function tableShape(def: Readonly<FieldDef>): 'plain' | 'rich' | undefined {
  const rows = blockFields(def, MARKDOWN_BLOCK_NAMES.table)?.rows?.def
  const row = rows?.kind === 'array' ? rows.of?.def : undefined
  if (row?.kind === 'object') {
    const cells = (row.fields as Record<string, AnyField> | undefined)?.cells?.def
    return cells?.kind === 'array' && cells.of?.def.kind === 'string' ? 'plain' : undefined
  }
  if (row?.kind === 'union') {
    const cells = (row.members?.row?.def.fields as Record<string, AnyField> | undefined)?.cells?.def
    const cell =
      cells?.kind === 'array' && cells.of?.def.kind === 'union' ? cells.of.def.members?.cell : undefined
    const value = (cell?.def.fields as Record<string, AnyField> | undefined)?.value
    return value?.def.kind === 'richText' ? 'rich' : undefined
  }
  return undefined
}

/**
 * Which of the four Markdown blocks a field declares, by name and shape
 * (`blocks.ts`). A block with one of the names and another shape is an
 * ordinary custom block: it is written as a `json:object` fence, and the
 * Markdown syntax stays refused.
 */
export function markdownBlocksOf(field: RichTextField): {
  code: boolean
  image: boolean
  table: 'plain' | 'rich' | false
  horizontalRule: boolean
} {
  const def = defOf(field)
  const fields = (name: string) => blockFields(def, name)
  return {
    code: fields(MARKDOWN_BLOCK_NAMES.code)?.code?.def.kind === 'string',
    image: fields(MARKDOWN_BLOCK_NAMES.image)?.src?.def.kind === 'string',
    table: tableShape(def) ?? false,
    horizontalRule: fields(MARKDOWN_BLOCK_NAMES.horizontalRule) !== undefined,
  }
}

/** The form every custom block can take: the block as stored, in a fence. */
const fenced = (value: unknown) => `\`\`\`json:object\n${JSON.stringify(value, null, 2)}\n\`\`\``

/** A `src` that can stand in `![alt](src)` as it is. */
const PLAIN_SRC = /^[^\s<>()\\]+$/

/**
 * The converter already maps fenced code and images onto blocks named `code`
 * and `image`, and tables onto a `table`. Where the schema has no such block
 * it keeps what it can as text and reports the loss, which refuses the
 * write. Four things are ours:
 *
 * - The converter's name for a rule, `horizontal-rule`, is not a name a
 *   Vandra block can have. Ours is `horizontalRule`.
 * - The converter's table keeps column alignment as a list with `null` for
 *   "not said". A Vandra list cannot hold `null`, so ours says `none`, and
 *   leaves the list out when no column is aligned.
 * - A table with no rows has no Markdown form, and the converter writes
 *   nothing for it. It goes in a fence.
 * - The converter writes any image `src` into `![alt](src)`, and one with a
 *   space or a bracket does not read back as an image. It goes in a fence.
 *
 * In both fence cases the converter would otherwise find that the stored
 * value does not survive the trip and give up on every key in the field.
 */
function blockConverters(def: Readonly<FieldDef>, problems: MarkdownProblem[]) {
  const has = markdownBlocksOf(def)
  const serialize: Record<string, unknown> = {}
  const deserialize: Record<string, unknown> = {}

  if (has.image) {
    serialize[MARKDOWN_BLOCK_NAMES.image] = (options: { value: Obj; isInline: boolean }) =>
      !options.isInline && (typeof options.value.src !== 'string' || !PLAIN_SRC.test(options.value.src))
        ? fenced(options.value)
        : DefaultImageRenderer(options as never)
  }

  if (has.horizontalRule) {
    serialize[MARKDOWN_BLOCK_NAMES.horizontalRule] = () => '---'
    deserialize.horizontalRule = ({ context }: { context: MatcherContext }) => ({
      _type: MARKDOWN_BLOCK_NAMES.horizontalRule,
      _key: context.keyGenerator(),
    })
  }

  if (has.table) {
    const fields = blockFields(def, MARKDOWN_BLOCK_NAMES.table) ?? {}
    const hasHeader = fields.headerRows?.def.kind === 'number'
    const hasAlignment = fields.alignment !== undefined
    const plain = has.table === 'plain'
    const codeInCells = (def.decorators ?? DEFAULT_RICH_TEXT_DECORATORS).includes('code')

    serialize[MARKDOWN_BLOCK_NAMES.table] = (options: { value: Obj; isInline: boolean }) => {
      const { rows, alignment } = options.value
      if (!options.isInline && (!Array.isArray(rows) || rows.length === 0)) return fenced(options.value)
      const value = plain ? plainTableOut(options.value, hasHeader, codeInCells) : options.value
      // A plain table that is not in its shape is an ordinary custom block.
      if (!value) return fenced(options.value)
      return DefaultTableRenderer({
        ...options,
        value: {
          ...value,
          alignment: Array.isArray(alignment)
            ? alignment.map((side) => (side === 'none' ? null : side))
            : undefined,
        },
      } as never)
    }
    deserialize.table = ({ context, value }: { context: MatcherContext; value: ConverterTable }) => {
      const headerRows = value.headerRows ?? 0
      const alignment = (value.alignment ?? []).map((side) => side ?? 'none')
      const aligned = alignment.some((side) => side !== 'none')
      if (plain && !hasHeader && headerRows === 0)
        problems.push({
          kind: 'markdown',
          message: "The first row of this field's table is its header, so the header row cannot be empty.",
        })
      if (!plain && !hasHeader && headerRows > 0)
        problems.push({
          kind: 'markdown',
          message:
            'The table has a header row, and this field\'s table has no "headerRows" field. Leave the cells of the first row empty.',
        })
      if (aligned && !hasAlignment)
        problems.push({
          kind: 'markdown',
          message:
            'The table aligns its columns, and this field\'s table has no "alignment" field. Write the delimiter row as | --- | --- |.',
        })
      return {
        _type: MARKDOWN_BLOCK_NAMES.table,
        _key: context.keyGenerator(),
        ...(hasHeader ? { headerRows } : {}),
        ...(aligned && hasAlignment ? { alignment } : {}),
        rows: plain ? plainRowsIn(value.rows, problems, codeInCells) : value.rows,
      }
    }
  }
  return { serialize, deserialize }
}

type ConverterTable = {
  headerRows?: number
  alignment?: Array<Alignment | null>
  rows: Array<{ _key: string; cells: Array<{ value: unknown[] }> }>
}

/** A plain cell as pieces of text and code. The text between two backticks is code. */
function cellSpans(text: string, codeInCells: boolean): Array<{ text: string; code: boolean }> {
  const parts = codeInCells ? text.split(/`([^`]+)`/) : [text]
  return parts.map((part, n) => ({ text: part, code: n % 2 === 1 })).filter((span) => span.text !== '')
}

/** Spans as `[text, isCode]`, with neighbours of the same kind joined, plain ones only. */
function mergeSpans(children: Obj[]): Array<[string, boolean]> {
  const out: Array<[string, boolean]> = []
  for (const child of children) {
    const marks = Array.isArray(child.marks) ? child.marks : []
    const code = marks.includes('code')
    const last = out.at(-1)
    if (last && !last[1] && !code) last[0] += String(child.text ?? '')
    else out.push([String(child.text ?? ''), code])
  }
  return out
}

/**
 * A plain table in the shape the converter writes: each cell one paragraph,
 * with the text between backticks as code. Keys are made from the row's own,
 * so they are the same on every trip. `undefined` when the stored value is
 * not rows of string cells.
 */
function plainTableOut(table: Obj, hasHeader: boolean, codeInCells: boolean): Obj | undefined {
  const rows = table.rows as unknown[]
  const out: Obj[] = []
  for (const [at, row] of rows.entries()) {
    if (!isObj(row)) return undefined
    const cells = row.cells ?? []
    if (!Array.isArray(cells) || !cells.every((cell) => typeof cell === 'string')) return undefined
    const rowKey = typeof row._key === 'string' ? row._key : `row${at}`
    out.push({
      _type: 'row',
      _key: rowKey,
      cells: (cells as string[]).map((text, column) => {
        const key = `${rowKey}-${column}`
        const spans = cellSpans(text, codeInCells)
        const children = (spans.length ? spans : [{ text: '', code: false }]).map((span, n) => ({
          _type: 'span',
          _key: `${key}-${n}`,
          text: span.text,
          marks: span.code ? ['code'] : [],
        }))
        return {
          _type: 'cell',
          _key: key,
          value: [{ _type: 'block', _key: `${key}-p`, style: 'normal', markDefs: [], children }],
        }
      }),
    })
  }
  return { ...table, headerRows: hasHeader ? table.headerRows : 1, rows: out }
}

/** The converter's rows as rows of string cells. Anything a string cannot hold is a problem. */
function plainRowsIn(rows: ConverterTable['rows'], problems: MarkdownProblem[], codeInCells: boolean): Obj[] {
  const refuse = (what: string) =>
    problems.push({
      kind: 'markdown',
      message: `A table cell holds ${what}. The cells of this field's table are plain text, with \`code\` between backticks.`,
    })
  const cellText = (blocks: unknown[]): string =>
    blocks
      .map((block) => {
        if (!isObj(block) || block._type !== 'block' || block.listItem !== undefined) {
          refuse(isObj(block) && block._type === 'image' ? 'an image' : 'more than text')
          return ''
        }
        const children = Array.isArray(block.children) ? block.children : []
        const text = children
          .map((child) => {
            if (!isObj(child) || child._type !== 'span' || typeof child.text !== 'string') {
              refuse('more than text')
              return ''
            }
            const marks = Array.isArray(child.marks) ? child.marks : []
            const isCode = marks.length === 1 && marks[0] === 'code'
            if (marks.length > 0 && !isCode) refuse('a link or formatted text')
            return isCode ? `\`${child.text}\`` : child.text
          })
          .join('')
        // The string has to say the same thing when it is written out again.
        const again = cellSpans(text, codeInCells).map((span) => [span.text, span.code])
        const spans = mergeSpans(children as Obj[]).filter(([part]) => part !== '')
        if (JSON.stringify(again) !== JSON.stringify(spans))
          refuse('backticks that would not read back the same')
        return text
      })
      .join('\n\n')
  return rows.map((row) => ({ _key: row._key, cells: row.cells.map((cell) => cellText(cell.value)) }))
}

// ---------------------------------------------------------------------------
// Whitespace at the edge of decorated spans
// ---------------------------------------------------------------------------

/**
 * Moves leading and trailing whitespace out of spans that carry a decorator.
 *
 * Editors happily bold `"A "` (a double-click often selects the space after
 * a word). Markdown cannot write that: `**A **` is not emphasis in
 * CommonMark, so it reads back as literal asterisks. In
 * `@portabletext/markdown` 2.9.7 that both corrupts the text and makes the
 * converter give up on keeping keys for the whole field. Decorated
 * whitespace means nothing to a reader, so the decorator is dropped from the
 * whitespace before serialising. Annotations are left alone: `[A ](/x)` is
 * valid Markdown. The stored value is never changed by this: a block the
 * edit does not touch is written back as it was stored.
 */
export function normalizeMarkWhitespace(value: PortableText): PortableText {
  let n = 0
  return value.map((entry) => {
    if (entry._type !== 'block' || !Array.isArray((entry as PortableTextBlock).children)) return entry
    const block = entry as PortableTextBlock
    const annotationKeys = new Set((block.markDefs ?? []).map((mark) => mark._key))
    let changed = false
    const children = block.children.flatMap((span) => {
      if (span._type !== 'span' || typeof span.text !== 'string') return [span]
      const marks = span.marks ?? []
      const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(span.text)
      if (!marks.some((mark) => !annotationKeys.has(mark)) || !match || (match[1] === '' && match[3] === ''))
        return [span]
      changed = true
      const [, lead = '', core = '', trail = ''] = match
      const plainMarks = marks.filter((mark) => annotationKeys.has(mark))
      const out: PortableTextSpan[] = []
      if (lead) out.push({ ...span, _key: `${span._key}-ws${n++}`, text: lead, marks: plainMarks })
      if (core) out.push({ ...span, text: core })
      if (trail) out.push({ ...span, _key: `${span._key}-ws${n++}`, text: trail, marks: plainMarks })
      // An all-whitespace span keeps its key on the one piece left.
      if (!core && out[0]) out[0]._key = span._key
      return out
    })
    return changed ? { ...block, children } : entry
  })
}

// ---------------------------------------------------------------------------
// Out
// ---------------------------------------------------------------------------

function defOf(field: RichTextField): Readonly<FieldDef> {
  return 'def' in field ? field.def : field
}

/** A stored rich text value as Markdown. Custom blocks become `json:object` fences that keep their `_key`. */
export function toMarkdown(field: RichTextField, value: PortableText): string {
  const def = defOf(field)
  const { serialize } = converters(def, [])
  return portableTextToMarkdown(normalizeMarkWhitespace(value) as never, {
    schema: toPortableTextSchema(def),
    ...(serialize as object),
  })
}

// ---------------------------------------------------------------------------
// In
// ---------------------------------------------------------------------------

type Loss = { type: string; message: string; line?: number }

/**
 * Adds what the converter says the Markdown lost. A link our own matcher
 * turned down is already in `problems` with a clearer message, so the
 * converter's report of the same link is left out.
 */
function addLosses(problems: MarkdownProblem[], losses: readonly Loss[]): void {
  const explained = problems.length > 0
  for (const loss of losses) {
    if (explained && loss.type === 'annotation-dropped') continue
    problems.push({
      kind: 'markdown',
      message: loss.message,
      ...(loss.line !== undefined ? { line: loss.line } : {}),
    })
  }
}

/** A fresh value from Markdown, with new keys throughout. */
export function fromMarkdown(
  field: RichTextField,
  markdown: string,
  options: MarkdownOptions = {},
): MarkdownValue {
  const def = defOf(field)
  const problems: MarkdownProblem[] = []
  const { deserialize } = converters(def, problems, options.generateKey)
  let lost: readonly Loss[] = []
  const value = markdownToPortableText(markdown, {
    schema: toPortableTextSchema(def),
    ...(deserialize as object),
    onDegradation: ({ degradations }) => {
      lost = degradations
    },
  }) as unknown as PortableText
  addLosses(problems, lost)
  return { value, problems }
}

/**
 * A block with the keys of its spans and annotations replaced by their
 * positions, so two parses of the same Markdown compare equal even where the
 * converter had to make a key up.
 */
function shapeOf(entry: unknown): string {
  if (!isObj(entry) || entry._type !== 'block') return stable(entry)
  const marks = new Map<string, string>()
  const markDefs = (Array.isArray(entry.markDefs) ? entry.markDefs : []).map((mark, at) => {
    if (!isObj(mark)) return mark
    marks.set(String(mark._key), `#${at}`)
    return { ...mark, _key: `#${at}` }
  })
  const children = (Array.isArray(entry.children) ? entry.children : []).map((child) =>
    isObj(child)
      ? {
          ...child,
          _key: '',
          marks: (Array.isArray(child.marks) ? child.marks : []).map(
            (mark) => marks.get(String(mark)) ?? mark,
          ),
        }
      : child,
  )
  return stable({ ...entry, markDefs, children })
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    isObj(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  )
}

/**
 * The rows of an edited plain table with the stored rows' keys. The
 * converter keeps the keys of tables in its own shape, and a plain table is
 * not in it. A row whose cells are as stored takes that row's key, in order.
 * With the same number of rows, the rest pair up by position.
 */
function withStoredRowKeys(stored: Obj, edited: Obj): PortableText[number] {
  const before = Array.isArray(stored.rows) ? (stored.rows as Obj[]) : []
  const after = Array.isArray(edited.rows) ? (edited.rows as Obj[]) : []
  const cells = (row: Obj) => JSON.stringify(row.cells ?? [])
  const taken = new Set<number>()
  const match = new Map<number, number>()
  let from = 0
  for (const [at, row] of after.entries()) {
    const found = before.findIndex((old, i) => i >= from && isObj(old) && cells(old) === cells(row))
    if (found === -1) continue
    match.set(at, found)
    taken.add(found)
    from = found + 1
  }
  if (before.length === after.length)
    for (const at of after.keys()) if (!match.has(at) && !taken.has(at)) match.set(at, at)
  const keys = new Set<unknown>()
  const rows = after.map((row, at) => {
    const old = match.has(at) ? before[match.get(at)!] : undefined
    const key = isObj(old) && typeof old._key === 'string' && !keys.has(old._key) ? old._key : row._key
    keys.add(key)
    return { ...row, _key: key }
  })
  return { ...edited, rows } as unknown as PortableText[number]
}

function identityProblem(report: Extract<ReconciliationReport, { keyMatching: 'skipped' }>): MarkdownProblem {
  const why =
    report.reason === 'round-trip-mismatch'
      ? `the stored content does not survive a trip through Markdown. ${report.mismatch.message}`
      : 'the field is too large'
  const first = report.reason === 'round-trip-mismatch' ? report.mismatch.storedPath[0] : undefined
  return {
    kind: 'identity',
    message: `Block identity could not be kept: ${why}. Writing this Markdown would replace every block and could undo someone else's edit. Patch single blocks by _key instead.`,
    ...(isObj(first) && typeof first._key === 'string' ? { block: first._key } : {}),
  }
}

/**
 * Edited Markdown laid over a stored value (spec section 07).
 *
 * A block the edit did not touch comes back as the stored block itself, so a
 * diff against the stored value holds only what the writer changed. A block
 * the edit changed keeps its `_key`, and the keys of its spans and
 * annotations where the converter can match them.
 *
 * `problems` lists what should stop the write: Markdown the field cannot
 * hold, stored content Markdown cannot express inside a block the edit
 * changes, and the case where no key could be kept at all.
 */
export function reconcileMarkdown(
  field: RichTextField,
  stored: PortableText,
  markdown: string,
  options: MarkdownOptions = {},
): MarkdownValue {
  const def = defOf(field)
  if (stored.length === 0) return fromMarkdown(def, markdown, options)

  const schema = toPortableTextSchema(def)
  const normalized = normalizeMarkWhitespace(stored)
  const run = (text: string, problems: MarkdownProblem[]) => {
    let report: ReconciliationReport | undefined
    const value = applyMarkdownEdit(normalized as never, text, {
      schema,
      ...(converters(def, problems, options.generateKey) as object),
      onReconciliation: (r) => {
        report = r
      },
    }) as unknown as PortableText
    return { value, report: report as ReconciliationReport | undefined }
  }

  // What the stored value looks like after a trip through Markdown with
  // nothing edited. A block of the edit that looks the same was not touched.
  const untouched = run(toMarkdown(def, stored), [])
  const problems: MarkdownProblem[] = []
  const edited = run(markdown, problems)
  for (const report of [untouched.report, edited.report])
    if (report?.keyMatching === 'skipped') return { value: edited.value, problems: [identityProblem(report)] }

  const storedByKey = new Map(stored.map((block) => [block._key, block]))
  const plainTable = tableShape(def) === 'plain'
  const baseline = new Map(untouched.value.map((block) => [block._key, shapeOf(block)]))
  const changed = new Set<string>()
  const value = edited.value.map((block) => {
    const original = storedByKey.get(block._key)
    if (original && baseline.get(block._key) === shapeOf(block)) return original
    if (original) changed.add(block._key)
    return original && plainTable && block._type === MARKDOWN_BLOCK_NAMES.table
      ? withStoredRowKeys(original as Obj, block as Obj)
      : block
  })

  const report = edited.report
  if (report) {
    addLosses(problems, report.markdownLosses)
    for (const object of report.undeclaredObjects)
      problems.push({ kind: 'markdown', message: object.message })
    // Stored content Markdown could not show is only at risk in a block the edit rewrites.
    for (const loss of report.hiddenLosses) {
      const first = loss.path[0]
      const key = isObj(first) && typeof first._key === 'string' ? first._key : undefined
      if (key !== undefined && !changed.has(key)) continue
      problems.push({
        kind: 'stored',
        message: `${loss.message}. Markdown cannot express this, so the edit would lose it. Patch the block as Portable Text instead.`,
        ...(key !== undefined ? { block: key } : {}),
      })
    }
  }
  return { value, problems }
}
