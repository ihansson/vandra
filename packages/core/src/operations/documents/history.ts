import { ASSET_TYPE, type StoredDocument } from '../../document.js'
import { VandraError } from '../../errors.js'
import type { PatchStep } from '../../patch.js'
import type { HistoryEntry, Mutation } from '../../store.js'
import { defineOperation, type OperationContext } from '../define.js'
import { s } from '../input.js'
import { toStoredForm } from '../walk.js'
import {
  documentOutput,
  dryRunInput,
  expectedTypeInput,
  idInput,
  issuesOutput,
  warningsOutput,
} from './schemas.js'
import {
  ASSET_COMPUTED_FIELDS,
  assertType,
  loadCopies,
  notFound,
  readableIds,
  stamp,
  validateForWrite,
  workingPerspective,
  writeFailure,
  writeLevel,
} from './shared.js'

/**
 * The history of a document the actor may read. A document that has been
 * deleted has no copy to test a read filter against, so its history is shown
 * only to an actor who may read every document of its type.
 */
async function readHistory(ctx: OperationContext, id: string) {
  const [copies] = await loadCopies(ctx, [id])
  const entries: HistoryEntry[] = []
  for await (const entry of ctx.store.history!(id)) entries.push(entry)
  if (copies?.current) {
    if (!(await readableIds(ctx, [copies.current], workingPerspective(ctx))).has(id)) throw notFound(id)
  } else {
    const type = entries.find((entry) => entry.doc)?.doc?._type
    if (type === undefined || ctx.access.read(type, { perspective: workingPerspective(ctx) }) !== true)
      throw notFound(id)
  }
  return { copies: copies!, entries }
}

export const history = defineOperation({
  name: 'documents.history',
  description:
    'The writes made to a document, newest first: the revision, who made it, when, with which operation and, where the store keeps it, the patch.',
  input: s.object({
    id: idInput(),
    limit: s.number().int().min(1).max(500).optional().describe('Defaults to 50.'),
    content: s.boolean().optional().describe('Also return the document as it was at each revision.'),
  }),
  output: s.object({
    entries: s.array(
      s.object({
        rev: s.string(),
        actor: s.string(),
        time: s.string(),
        operation: s.string(),
        patch: s.custom<PatchStep[]>({ jsonSchema: { type: 'array' } }).optional(),
        document: documentOutput.optional(),
      }),
    ),
  }),
  permission: 'documents.history',
  mutates: false,
  idempotent: true,
  requires: ['history'],
  readsDrafts: true,
  async run(ctx, input) {
    const { entries } = await readHistory(ctx, input.id)
    return {
      entries: entries.slice(0, input.limit ?? 50).map((entry) => ({
        rev: entry.rev,
        actor: entry.actor,
        time: entry.time,
        operation: entry.operation,
        ...(entry.patch ? { patch: entry.patch } : {}),
        ...(input.content && entry.doc ? { document: entry.doc } : {}),
      })),
    }
  },
})

export const restore = defineOperation({
  name: 'documents.restore',
  description:
    'Write the content of an old revision as a new draft. History is never rewritten, so a restore can itself be undone.',
  input: s.object({
    id: idInput(),
    type: expectedTypeInput(),
    rev: s.string().describe('The revision to restore, from documents.history.'),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    document: documentOutput,
    incomplete: s.boolean(),
    issues: issuesOutput,
    warnings: warningsOutput(),
  }),
  permission: 'documents.restore',
  mutates: true,
  requires: ['history'],
  readsDrafts: true,
  async run(ctx, input) {
    const { copies, entries } = await readHistory(ctx, input.id)
    // A delete is recorded under the revision it removed, with no content. Skip those.
    const old = entries.find((entry) => entry.rev === input.rev && entry.doc)?.doc
    if (!old)
      throw new VandraError(
        'not_found',
        `"${input.id}" has no revision "${input.rev}" whose content the store still holds.`,
        { path: ['rev'], details: { id: input.id, rev: input.rev } },
      )
    const current = copies.current
    assertType(current ?? old, input.type)
    if (current && current._type !== old._type)
      throw new VandraError('conflict', `"${input.id}" is now a "${current._type}", not a "${old._type}".`)

    const content: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(old)) if (!name.startsWith('_')) content[name] = value
    // An asset keeps the file it has now. A restore brings back only what a person can edit.
    // A deleted asset has no file fields to keep, so it comes back with the ones it had.
    if (current && current._type === ASSET_TYPE)
      for (const name of ASSET_COMPUTED_FIELDS) content[name] = current[name]
    const base: StoredDocument = {
      ...content,
      _id: old._id,
      _type: old._type,
      _rev: current?._rev ?? '',
      _createdAt: current?._createdAt ?? old._createdAt,
      _updatedAt: '',
      _updatedBy: '',
      ...(old._locale !== undefined ? { _locale: old._locale } : {}),
      ...(old._translationKey !== undefined ? { _translationKey: old._translationKey } : {}),
    }
    const perspective = workingPerspective(ctx)
    const working = perspective === 'draft' ? copies.draft : copies.published
    let doc = stamp(ctx, toStoredForm(ctx.schema, base))
    if (perspective === 'draft' && !working && copies.published)
      doc = { ...doc, _baseRev: copies.published._rev }
    else if (working?._baseRev !== undefined) doc = { ...doc, _baseRev: working._baseRev }

    ctx.access.assertWrite(ctx.operation, { id: doc._id, type: doc._type, stored: current, proposed: doc })
    const { issues, warnings } = await validateForWrite(ctx, doc, writeLevel(ctx))
    let document = doc
    if (!input.dryRun) {
      const mutation: Mutation = working
        ? { op: 'replace', doc, perspective, ifRev: working._rev }
        : { op: 'create', doc, perspective }
      const result = await ctx.write([mutation])
      const first = result.results[0]
      if (!result.ok || !first?.ok) throw writeFailure(result, ctx.operation)
      document = { ...doc, _rev: first.rev ?? '' }
      ctx.emit(current ? 'document.updated' : 'document.created', document, document._rev)
    }
    return { document, incomplete: issues.length > 0, issues, warnings }
  },
})
