/**
 * `richText: 'markdown'` on the document operations (spec section 07). The
 * converter is loaded the first time a call asks for it.
 */
import type { StoredDocument } from '../../document.js'
import { VandraError } from '../../errors.js'
import type { Patch, PatchStep } from '../../patch.js'
import type { RichTextFormat } from '../../rich-text/index.js'
import type { OperationContext } from '../define.js'
import { s } from '../input.js'

export const richTextInput = () =>
  s
    .enum(['markdown'])
    .optional()
    .describe(
      'Set to "markdown" to give and receive rich text fields as Markdown strings instead of Portable Text. Custom blocks are json:object fences that carry their _key. Blocks you leave unchanged keep their identity.',
    )

const load = () => import('../../rich-text/markdown-entry.js')

/** A document on its way out, with rich text as Markdown when the call asked for it. */
export async function outgoing<D extends StoredDocument>(
  ctx: OperationContext,
  doc: D,
  format: RichTextFormat | undefined,
): Promise<D> {
  return format ? (await load()).documentToMarkdown(ctx.schema, doc) : doc
}

/** Field values on their way in, with Markdown strings parsed where the schema expects rich text. */
export async function incomingFields(
  ctx: OperationContext,
  type: string,
  fields: Record<string, unknown> | undefined,
  format: RichTextFormat | undefined,
): Promise<Record<string, unknown> | undefined> {
  return format && fields ? (await load()).fieldsFromMarkdown(ctx.schema, type, fields) : fields
}

/** The document as it was at a revision, where the store keeps history that far back. */
async function atRevision(
  ctx: OperationContext,
  id: string,
  rev: string,
): Promise<StoredDocument | undefined> {
  if (!ctx.capabilities.history || !ctx.store.history) return undefined
  for await (const entry of ctx.store.history(id)) if (entry.rev === rev) return entry.doc
  return undefined
}

/**
 * The steps of a patch with its Markdown turned into steps on Portable Text.
 *
 * Markdown laid over stored blocks is a statement about the copy the writer
 * read. When the document has moved on since `ifRev`, the steps are worked
 * out against the copy at `ifRev`, so their `expect` values say what the
 * writer saw and the usual merge rules decide. Where that copy cannot be
 * had, the write is a conflict: working the steps out against the current
 * copy would quietly put the writer's stale text over someone else's edit.
 * For the same reason a whole field given as Markdown over stored blocks is
 * refused without `ifRev`: nothing then says which copy the writer read.
 */
export async function incomingSteps(
  ctx: OperationContext,
  current: StoredDocument,
  patch: Patch,
  format: RichTextFormat | undefined,
): Promise<PatchStep[]> {
  if (!format) return patch.patch
  const { expandMarkdownSteps } = await load()
  const moved = patch.ifRev !== undefined && patch.ifRev !== current._rev
  if (moved) {
    const seen = await atRevision(ctx, patch.id, patch.ifRev!)
    if (seen) return expandMarkdownSteps(ctx.schema, seen, patch.patch).steps
  }
  const expanded = expandMarkdownSteps(ctx.schema, current, patch.patch)
  if (patch.ifRev === undefined && expanded.overwritten.length > 0)
    throw new VandraError(
      'validation',
      'Markdown for a whole rich text field that already has content needs ifRev, the _rev of the copy you read. Without it, text someone else has changed since would be put back as you read it. Send ifRev, or patch single blocks.',
      {
        path: expanded.overwritten[0]!,
        details: { rule: 'markdown', reason: 'markdown_needs_ifRev', paths: expanded.overwritten },
      },
    )
  if (moved && expanded.reconciled)
    throw new VandraError(
      'conflict',
      `"${patch.id}" has changed since revision ${patch.ifRev}, and the Markdown was written against that revision. Read the document again and make the edit again, or patch single blocks with an expect.`,
      {
        details: { id: patch.id, ifRev: patch.ifRev, currentRev: current._rev, reason: 'markdown_base' },
      },
    )
  return expanded.steps
}
