import { ASSET_TYPE, type StoredDocument, stableStringify } from '../../document.js'
import { VandraError } from '../../errors.js'
import type { AnyTypeDef } from '../../schema/type.js'
import type { Mutation } from '../../store.js'
import { type ValidationIssue, type ValidationLookups, validateDocument } from '../../validation/index.js'
import { indexedLookups } from '../../validation/lookups.js'
import { publishFiles, unpublishFile } from '../assets.js'
import { defineOperation, type OperationContext } from '../define.js'
import { s } from '../input.js'
import { collectReferences } from '../walk.js'
import { dryRunInput, forceInput, idInput, warningsOutput } from './schemas.js'
import {
  assertUnreferenced,
  type Copies,
  loadCopies,
  loadForWrite,
  revConflict,
  stamp,
  withoutBaseRev,
  writeFailure,
} from './shared.js'

/** From this many documents published together, their unique values are checked against an index read once. */
const INDEX_FROM = 50

/**
 * Lookups for validating documents that are published together: each one
 * counts as published for the others, which is what lets documents that
 * reference each other go live in one call. Uniqueness also looks at the
 * others in the set.
 */
function publishLookups(ctx: OperationContext, set: ReadonlyMap<string, StoredDocument>): ValidationLookups {
  // One query for each document is right for a few. Many are answered from one read of each type instead.
  const base =
    set.size >= INDEX_FROM ? { ...ctx.lookups, isTaken: indexedLookups(ctx.store).isTaken } : ctx.lookups
  return {
    async documents(ids) {
      const found = new Map(await base.documents(ids))
      for (const id of ids) {
        const doc = set.get(id)
        if (doc) found.set(id, { ...(found.get(id) ?? { _type: doc._type }), published: true })
      }
      return found
    },
    async isTaken(check) {
      const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b)
      for (const other of set.values()) {
        if (other._id === check.excludeId || other._type !== check.type) continue
        if (!same(other[check.field], check.value)) continue
        if (Object.entries(check.scope).every(([name, value]) => same(other[name], value))) return true
      }
      return base.isTaken ? base.isTaken(check) : false
    },
  }
}

export const publish = defineOperation({
  name: 'documents.publish',
  description:
    'Make the current drafts of one or more documents the published versions, atomically where the store allows. Every document must pass complete validation. Documents that reference each other must be published together. Assets they use that are not yet published are published with them.',
  input: s.object({
    documents: s
      .array(
        s.object({
          id: idInput(),
          ifRev: s.string().optional().describe('The revision of the draft you last saw.'),
        }),
      )
      .min(1),
    force: forceInput('Publish even when the published copy changed after the draft was started.'),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    published: s.array(s.object({ id: s.string(), rev: s.string() })),
    warnings: warningsOutput().describe(
      'Warnings from the schema on the published documents, each with the id of its document. They never block publishing.',
    ),
  }),
  permission: 'documents.publish',
  mutates: true,
  destructive: false,
  idempotent: true,
  requires: ['drafts'],
  // A conflict shows both versions, and one of them is a draft.
  readsDrafts: true,
  async run(ctx, input) {
    const asked = new Map<string, string | undefined>()
    for (const entry of input.documents) asked.set(entry.id, entry.ifRev)

    const already: Array<{ id: string; rev: string }> = []
    const publishing = new Map<string, Copies>()
    for (const [id, ifRev] of asked) {
      const copies = await loadForWrite(ctx, id)
      if (!copies.draft) {
        // Nothing to publish. Repeating a publish is harmless.
        already.push({ id, rev: copies.published!._rev })
        continue
      }
      if (ifRev !== undefined && ifRev !== copies.draft._rev) throw revConflict(id, ifRev, copies.draft._rev)
      if (copies.published && copies.draft._baseRev !== copies.published._rev && !input.force)
        throw new VandraError(
          'conflict',
          `The published copy of "${id}" has changed since this draft was started. Review both versions, then publish again with force: true.`,
          {
            details: {
              id,
              reason: 'base_changed',
              baseRev: copies.draft._baseRev ?? null,
              publishedRev: copies.published._rev,
              draft: copies.draft,
              published: copies.published,
            },
          },
        )
      publishing.set(id, copies)
    }

    // An upload is published with the first document that uses it (spec section 09).
    const queue = [...publishing.values()]
    for (let next = queue.shift(); next; next = queue.shift()) {
      const assetIds = collectReferences(ctx.schema, next.draft!)
        .filter((ref) => ref.asset && !publishing.has(ref.id))
        .map((ref) => ref.id)
      for (const copies of await loadCopies(ctx, [...new Set(assetIds)])) {
        if (copies.published || !copies.draft || copies.draft._type !== ASSET_TYPE) continue
        publishing.set(copies.id, copies)
        queue.push(copies)
      }
    }

    const proposed = new Map<string, StoredDocument>()
    for (const [id, copies] of publishing) proposed.set(id, stamp(ctx, withoutBaseRev(copies.draft!)))
    const lookups = publishLookups(ctx, proposed)
    const failures: Array<{ id: string; issues: ValidationIssue[] }> = []
    const warnings: Array<ValidationIssue & { id: string }> = []
    for (const [id, doc] of proposed) {
      ctx.access.assertWrite(ctx.operation, {
        id,
        type: doc._type,
        stored: publishing.get(id)!.published,
        proposed: doc,
      })
      const result = await validateDocument(ctx.schema, doc, { level: 'complete', lookups })
      if (result.skipped.length)
        throw new VandraError('internal', `Validation skipped ${result.skipped.join(' and ')}.`)
      if (!result.ok) failures.push({ id, issues: result.issues })
      for (const warning of result.warnings) warnings.push({ id, ...warning })
    }
    if (failures.length > 0) {
      // The documents that would have to be published too.
      const wanted = new Set<string>()
      for (const { id } of failures)
        for (const ref of collectReferences(ctx.schema, proposed.get(id)!))
          if (!ref.weak && !proposed.has(ref.id)) wanted.add(ref.id)
      const targets = await ctx.lookups.documents([...wanted])
      const publishWith = [...wanted].filter((id) => targets.get(id)?.published === false)
      const first = failures[0]!
      const count = failures.reduce((sum, failure) => sum + failure.issues.length, 0)
      const more = count > 1 ? ` (and ${count - 1} more)` : ''
      const hint = publishWith.length ? ` Publish these with it: ${publishWith.join(', ')}.` : ''
      throw new VandraError(
        'validation',
        `"${first.id}" cannot be published: ${first.issues[0]!.message}${more}${hint}`,
        {
          details: {
            documents: failures,
            issues: failures.flatMap(({ id, issues }) => issues.map((issue) => ({ id, ...issue }))),
            publishWith,
          },
        },
      )
    }

    if (input.dryRun)
      return {
        published: [...already, ...[...publishing.values()].map((c) => ({ id: c.id, rev: c.draft!._rev }))],
        warnings,
      }

    const mutations: Mutation[] = []
    for (const [id, copies] of publishing) {
      const doc = proposed.get(id)!
      mutations.push(
        copies.published
          ? { op: 'replace', doc, perspective: 'published', ifRev: copies.published._rev }
          : { op: 'create', doc, perspective: 'published' },
        { op: 'delete', id, perspective: 'draft', ifRev: copies.draft!._rev },
      )
    }
    const published = [...already]
    if (mutations.length > 0) {
      // The files first, then the documents (spec section 09), so a published
      // asset never points at a file that is not served.
      const undo = await publishFiles(
        ctx,
        [...publishing.values()]
          .filter((copies) => !copies.published && copies.draft!._type === ASSET_TYPE)
          .map((copies) => copies.draft!),
      )
      const result = await ctx.write(mutations)
      if (!result.ok) {
        await undo()
        throw writeFailure(result, ctx.operation)
      }
      for (const entry of result.results)
        if (entry.ok && entry.perspective === 'published') {
          published.push({ id: entry.id, rev: entry.rev ?? '' })
          ctx.emit('document.published', proposed.get(entry.id)!, entry.rev)
        }
    }
    return { published, warnings }
  },
})

export const unpublish = defineOperation({
  name: 'documents.unpublish',
  description:
    'Remove the published copy of a document, so it is no longer visible to published queries. Nothing is lost: an existing draft is kept as it is, and otherwise the published content becomes the draft. Refused while published documents reference it, unless forced.',
  input: s.object({
    id: idInput(),
    ifRev: s.string().optional().describe('The revision of the published copy you last saw.'),
    force: forceInput(
      'Unpublish even when published documents reference it, leaving those references dangling.',
    ),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    id: s.string(),
    unpublished: s
      .boolean()
      .describe('False when there was no published copy. In a dry run, whether it would be unpublished.'),
    rev: s.string().optional().describe('The revision of the draft that remains.'),
  }),
  permission: 'documents.unpublish',
  mutates: true,
  // A revision conflict names the draft's revision.
  readsDrafts: true,
  destructive: true,
  idempotent: true,
  requires: ['drafts'],
  async run(ctx, input) {
    const copies = await loadForWrite(ctx, input.id)
    const published = copies.published
    if (!published) return { id: input.id, unpublished: false, rev: copies.draft!._rev }
    if (input.ifRev !== undefined && input.ifRev !== published._rev)
      throw revConflict(input.id, input.ifRev, published._rev)
    ctx.access.assertWrite(ctx.operation, {
      id: input.id,
      type: published._type,
      stored: published,
      proposed: null,
    })
    await assertUnreferenced(ctx, input.id, 'unpublish', { drafts: false, force: input.force })
    // A dry run has made every check a real one makes. The draft that would remain is not made.
    if (input.dryRun)
      return { id: input.id, unpublished: true, ...(copies.draft ? { rev: copies.draft._rev } : {}) }
    const remove: Mutation = { op: 'delete', id: input.id, perspective: 'published', ifRev: published._rev }
    const result = await ctx.write(
      copies.draft
        ? [remove]
        : [{ op: 'create', doc: withoutBaseRev(published), perspective: 'draft' }, remove],
    )
    if (!result.ok) throw writeFailure(result, ctx.operation)
    await unpublishFile(ctx, published)
    const made = result.results.find((entry) => entry.ok && entry.perspective === 'draft')
    const rev = (made?.ok ? made.rev : undefined) ?? copies.draft?._rev
    ctx.emit('document.unpublished', published, rev)
    return { id: input.id, unpublished: true, ...(rev !== undefined ? { rev } : {}) }
  },
})

export const discardDraft = defineOperation({
  name: 'documents.discardDraft',
  description:
    'Remove the draft of a document and leave the published copy as it was. A document that was never published is removed altogether, which is refused while other documents reference it, unless forced.',
  input: s.object({
    id: idInput(),
    ifRev: s.string().optional().describe('The revision of the draft you last saw.'),
    ifPublishedRev: s
      .string()
      .optional()
      .describe(
        'The revision of the published copy you expect to be left with. Refused when there is no published copy or it has changed, so a document someone unpublished meanwhile is not removed.',
      ),
    force: forceInput('Discard a never-published document even when other documents reference it.'),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    id: s.string(),
    discarded: s
      .boolean()
      .describe('False when there was no draft. In a dry run, whether it would be discarded.'),
  }),
  permission: 'documents.discardDraft',
  mutates: true,
  // A revision conflict names the draft's revision.
  readsDrafts: true,
  destructive: true,
  idempotent: true,
  requires: ['drafts'],
  async run(ctx, input) {
    const copies = await loadForWrite(ctx, input.id)
    const draft = copies.draft
    if (!draft) return { id: input.id, discarded: false }
    if (input.ifRev !== undefined && input.ifRev !== draft._rev)
      throw revConflict(input.id, input.ifRev, draft._rev)
    if (input.ifPublishedRev !== undefined && input.ifPublishedRev !== copies.published?._rev)
      throw new VandraError(
        'conflict',
        copies.published
          ? `The published copy of "${input.id}" has changed since you last saw it, so its draft was kept.`
          : `"${input.id}" is no longer published, so discarding its draft would remove the document. The draft was kept.`,
        {
          details: {
            id: input.id,
            reason: 'published_changed',
            publishedRev: copies.published?._rev ?? null,
          },
        },
      )
    ctx.access.assertWrite(ctx.operation, {
      id: input.id,
      type: draft._type,
      stored: draft,
      proposed: copies.published,
    })
    if (!copies.published)
      await assertUnreferenced(ctx, input.id, 'delete', { drafts: true, force: input.force })
    if (input.dryRun) return { id: input.id, discarded: true }
    const result = await ctx.write([{ op: 'delete', id: input.id, perspective: 'draft', ifRev: draft._rev }])
    if (!result.ok) throw writeFailure(result, ctx.operation)
    if (copies.published) ctx.emit('document.updated', copies.published, copies.published._rev)
    else ctx.emit('document.deleted', draft)
    return { id: input.id, discarded: true }
  },
})

export const remove = defineOperation({
  name: 'documents.delete',
  description:
    'Remove a document: both its draft and its published copy. Refused while other documents reference it, unless forced. A singleton cannot be deleted.',
  input: s.object({
    id: idInput(),
    ifRev: s
      .string()
      .optional()
      .describe('The revision you last saw: the draft where there is one, else the published copy.'),
    force: forceInput('Delete even when other documents reference it, leaving those references dangling.'),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    id: s.string(),
    deleted: s.boolean().describe('In a dry run, whether it would be deleted.'),
  }),
  permission: 'documents.delete',
  mutates: true,
  // A revision conflict names the draft's revision.
  readsDrafts: true,
  destructive: true,
  idempotent: false,
  async run(ctx, input) {
    const copies = await loadForWrite(ctx, input.id)
    const current = copies.current!
    const types = ctx.schema.types as Record<string, AnyTypeDef>
    const type = Object.hasOwn(types, current._type) ? types[current._type] : undefined
    if (type?.singleton && !type.localized)
      throw new VandraError(
        'validation',
        `"${current._type}" is a singleton and cannot be deleted. Unpublish it to take it offline.`,
        { path: ['id'], details: { rule: 'singleton' } },
      )
    if (input.ifRev !== undefined && input.ifRev !== current._rev)
      throw revConflict(input.id, input.ifRev, current._rev)
    ctx.access.assertWrite(ctx.operation, {
      id: input.id,
      type: current._type,
      stored: current,
      proposed: null,
    })
    await assertUnreferenced(ctx, input.id, 'delete', { drafts: true, force: input.force })
    if (input.dryRun) return { id: input.id, deleted: true }
    const mutations: Mutation[] = []
    if (copies.draft)
      mutations.push({ op: 'delete', id: input.id, perspective: 'draft', ifRev: copies.draft._rev })
    if (copies.published)
      mutations.push({ op: 'delete', id: input.id, perspective: 'published', ifRev: copies.published._rev })
    const result = await ctx.write(mutations)
    if (!result.ok) throw writeFailure(result, ctx.operation)
    // The file itself stays, as after any delete, but it is no longer public.
    if (copies.published) await unpublishFile(ctx, copies.published)
    ctx.emit('document.deleted', current)
    return { id: input.id, deleted: true }
  },
})
