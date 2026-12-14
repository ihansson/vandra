/**
 * Markdown in and out for agents (spec 07), behind Vandra's own interface.
 *
 * `readMarkdown` serialises a stored rich text value. `writeMarkdown` takes
 * the stored value and edited Markdown, keeps the `_key` of every block the
 * edit did not change, and returns the new value, a minimal block-level
 * patch, and the problems that should stop the write: content the edit
 * loses, content the schema cannot hold, and block types it does not allow.
 */

import {
  applyMarkdownEdit,
  markdownToPortableText,
  portableTextToMarkdown,
  type ReconciliationReport,
} from '@portabletext/markdown'
import type { AnyField, PatchStep, Path, PortableText } from '@vandra/core'
import { diffBlocks } from './patches.js'
import { toCompiledSchema } from './schema.js'

export interface MarkdownWrite {
  value: PortableText
  patch: PatchStep[]
  /** Human-readable reasons to refuse the write. Empty when it is safe. */
  problems: string[]
  /** `skipped` means no stored key could be kept: the write is a full rewrite. */
  keyMatching: ReconciliationReport['keyMatching'] | undefined
  report: ReconciliationReport | undefined
}

export function readMarkdown(field: AnyField, value: PortableText): string {
  return portableTextToMarkdown(normalizeMarkWhitespace(value) as never, { schema: toCompiledSchema(field) })
}

type Span = { _type: 'span'; _key: string; text: string; marks?: string[] }
type TextBlock = {
  _type: 'block'
  _key: string
  children: Array<Span | { _type: string; _key: string }>
  markDefs?: { _key: string }[]
}

/**
 * Moves leading and trailing whitespace out of spans that carry a decorator.
 *
 * Editors happily bold `"A "` or `" "` (a double-click often selects the
 * space after a word). Markdown cannot write that: `**A **` is not emphasis
 * in CommonMark, so it reads back as literal asterisks. In
 * `@portabletext/markdown` 2.9.7 that both corrupts the text and makes
 * `applyMarkdownEdit` give up on keeping keys for the whole field. Bold
 * whitespace means nothing to a reader, so it is safe to drop the mark from
 * the whitespace. Annotations are left alone: `[A ](/x)` is valid Markdown.
 */
export function normalizeMarkWhitespace(value: PortableText): PortableText {
  let n = 0
  return value.map((block) => {
    if (block._type !== 'block') return block
    const b = block as unknown as TextBlock
    const annotationKeys = new Set((b.markDefs ?? []).map((m) => m._key))
    let changed = false
    const children = b.children.flatMap((child) => {
      if (child._type !== 'span') return [child]
      const span = child as Span
      const decorators = (span.marks ?? []).filter((m) => !annotationKeys.has(m))
      const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(span.text)
      if (decorators.length === 0 || !match || (match[1] === '' && match[3] === '')) return [span]
      changed = true
      const [, lead = '', core = '', trail = ''] = match
      const plainMarks = (span.marks ?? []).filter((m) => annotationKeys.has(m))
      const out: Span[] = []
      if (lead) out.push({ ...span, _key: `${span._key}-ws${n++}`, text: lead, marks: plainMarks })
      if (core) out.push({ ...span, text: core })
      if (trail) out.push({ ...span, _key: `${span._key}-ws${n++}`, text: trail, marks: plainMarks })
      // An all-whitespace span keeps its key on the one piece left.
      if (!core && out[0]) out[0]._key = span._key
      return out
    })
    return changed ? ({ ...b, children } as unknown as typeof block) : block
  })
}

/** A fresh value from Markdown, for a field that has no stored value yet. */
export function parseMarkdown(field: AnyField, markdown: string): PortableText {
  return markdownToPortableText(markdown, { schema: toCompiledSchema(field) }) as PortableText
}

export function writeMarkdown(
  field: AnyField,
  fieldPath: Path,
  stored: PortableText,
  markdown: string,
): MarkdownWrite {
  const schema = toCompiledSchema(field)
  let report: ReconciliationReport | undefined
  const value = applyMarkdownEdit(normalizeMarkWhitespace(stored) as never, markdown, {
    schema,
    onReconciliation: (r) => {
      report = r
    },
  }) as PortableText
  const problems: string[] = []
  if (report) {
    problems.push(
      ...report.hiddenLosses.map((l) => l.message),
      ...report.markdownLosses.map((l) => l.message),
      ...report.undeclaredObjects.map((o) => o.message),
    )
    // Without key matching the write replaces every block. Its `remove`
    // steps carry no `expect`, so it would silently undo a concurrent edit to
    // any other block. Refuse it, and let the caller patch blocks instead.
    if (report.keyMatching === 'skipped') {
      problems.push(
        `Block identity could not be kept (${report.reason}${report.reason === 'round-trip-mismatch' ? `: ${report.mismatch.message}` : ''}). Patch single blocks instead.`,
      )
    }
  }
  return {
    value,
    patch: diffBlocks(fieldPath, stored, value),
    problems,
    keyMatching: report?.keyMatching,
    report,
  }
}
