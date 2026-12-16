/**
 * What the document operations share: reading both copies of a document,
 * checking the read rule for one document, validating, and turning store
 * failures into errors.
 */
import { ASSET_TYPE, type Perspective, type StoredDocument, stableStringify } from '../../document.js'
import { VandraError } from '../../errors.js'
import type { AnyTypeDef } from '../../schema/type.js'
import type { MutationResult, WriteResult } from '../../store.js'
import {
  type ValidationIssue,
  type ValidationLookups,
  validateDocument,
  validationError,
} from '../../validation/index.js'
import type { OperationContext } from '../define.js'
import { collectReferences } from '../walk.js'

/** The fields of an asset that core computes from the file itself. Only an upload sets them. */
export const ASSET_COMPUTED_FIELDS = ['filename', 'mimeType', 'size', 'hash'] as const

/**
 * Refuse a write that changes what an asset document says about its file.
 * The hash names the file in the asset store, so changing it would point the
 * document at someone else's bytes.
 */
export function assertAssetFileKept(stored: StoredDocument, proposed: StoredDocument): void {
  if (stored._type !== ASSET_TYPE) return
  for (const name of ASSET_COMPUTED_FIELDS)
    if (stableStringify(stored[name]) !== stableStringify(proposed[name]))
      throw new VandraError('validation', `"${name}" is computed from the file and cannot be changed.`, {
        path: [name],
      })
}

/** Both copies of one document. */
export interface Copies {
  id: string
  draft: StoredDocument | null
  published: StoredDocument | null
  /** What the draft perspective shows: the draft where one exists, else the published copy. */
  current: StoredDocument | null
}

export async function loadCopies(ctx: OperationContext, ids: readonly string[]): Promise<Copies[]> {
  const list = [...ids]
  const published = await ctx.store.get(list, { perspective: 'published' })
  const drafts = ctx.capabilities.drafts ? await ctx.store.get(list, { perspective: 'draft' }) : []
  return list.map((id, at) => {
    // A preview actor sees a draft only of the documents its token covers.
    const draft = ctx.draftIds && !ctx.draftIds.has(id) ? null : (drafts[at] ?? null)
    const pub = published[at] ?? null
    return { id, draft, published: pub, current: draft ?? pub }
  })
}

/** Refuse a document whose type is not the one the caller named. */
export function assertType(doc: StoredDocument, expected: string | undefined): void {
  if (expected === undefined || doc._type === expected) return
  throw new VandraError('validation', `"${doc._id}" is a "${doc._type}", not a "${expected}".`, {
    path: ['type'],
    details: { id: doc._id, expected, actual: doc._type },
  })
}

export function notFound(id: string): VandraError {
  return new VandraError('not_found', `There is no document with the id "${id}".`, { details: { id } })
}

/**
 * The ids, out of these documents, that the actor's read rule lets through.
 * A rule that is a filter is answered by the query engine, so it means here
 * exactly what it means in a query.
 */
export async function readableIds(
  ctx: OperationContext,
  docs: readonly StoredDocument[],
  perspective: Perspective,
): Promise<Set<string>> {
  const visible = new Set<string>()
  const byType = new Map<string, string[]>()
  for (const doc of docs) byType.set(doc._type, [...(byType.get(doc._type) ?? []), doc._id])
  for (const [type, ids] of byType) {
    if (!Object.hasOwn(ctx.schema.types, type)) continue
    const rule = ctx.access.read(type, { perspective })
    if (rule === false) continue
    if (rule === true) {
      for (const id of ids) visible.add(id)
      continue
    }
    const found = await ctx.engine.execute(
      { from: type, where: { _id: { in: ids } }, select: { _id: true }, perspective, limit: ids.length },
      ctx.reading,
    )
    for (const row of found.items as Array<{ _id: string }>) visible.add(row._id)
  }
  return visible
}

/** The perspective writes work in: drafts where the store keeps them. */
export function workingPerspective(ctx: OperationContext): Perspective {
  return ctx.capabilities.drafts ? 'draft' : 'published'
}

/**
 * Both copies of a document the actor is about to write. A document the
 * actor's read rule hides is reported as missing, so a write can never be
 * used to learn about, or return, content the actor cannot read.
 */
export async function loadForWrite(ctx: OperationContext, id: string): Promise<Copies> {
  const [copies] = await loadCopies(ctx, [id])
  if (!copies?.current) throw notFound(id)
  const visible = await readableIds(ctx, [copies.current], workingPerspective(ctx))
  if (!visible.has(id)) throw notFound(id)
  return copies
}

export function typeDef(ctx: OperationContext, name: string): AnyTypeDef {
  const types = ctx.schema.types as Record<string, AnyTypeDef>
  if (!Object.hasOwn(types, name))
    throw new VandraError('validation', `"${name}" is not a type in the schema.`, {
      path: ['type'],
      details: { expected: `one of: ${Object.keys(types).join(', ')}` },
    })
  return types[name]!
}

/**
 * Validate a document about to be written. Runs the complete level once.
 * Structural issues always block. Complete issues block when `level` is
 * `complete`, and are otherwise returned so the caller can report what is
 * left before the document can be published. Warnings never block.
 */
export async function validateForWrite(
  ctx: OperationContext,
  doc: StoredDocument,
  level: 'structural' | 'complete',
  lookups: ValidationLookups = ctx.lookups,
): Promise<{ issues: ValidationIssue[]; warnings: ValidationIssue[] }> {
  const result = await validateDocument(ctx.schema, doc, { level: 'complete', lookups })
  if (result.skipped.length)
    throw new VandraError('internal', `Validation skipped ${result.skipped.join(' and ')}.`)
  const blocking =
    level === 'complete' ? result.issues : result.issues.filter((i) => i.level === 'structural')
  if (blocking.length) throw validationError(blocking)
  return { issues: result.issues, warnings: result.warnings }
}

/** The level a write to the working copy must pass (spec section 04). */
export function writeLevel(ctx: OperationContext): 'structural' | 'complete' {
  return ctx.capabilities.drafts ? 'structural' : 'complete'
}

/** Set the system fields core owns on a copy about to be written. */
export function stamp<D extends StoredDocument>(ctx: OperationContext, doc: D, created = false): D {
  const now = ctx.now()
  return { ...doc, ...(created ? { _createdAt: now } : {}), _updatedAt: now, _updatedBy: ctx.actor.id }
}

export function withoutBaseRev<D extends StoredDocument>(doc: D): D {
  const { _baseRev: _dropped, ...rest } = doc
  return rest as D
}

/** The error for a store write that did not go through. */
export function writeFailure(result: WriteResult, operation: string): VandraError {
  const failed = result.results.find((entry): entry is Extract<MutationResult, { ok: false }> => !entry.ok)
  if (!failed) return new VandraError('internal', `${operation} could not be written.`)
  return new VandraError(failed.code, failed.message, {
    details: {
      id: failed.id,
      perspective: failed.perspective,
      ...(failed.currentRev !== undefined ? { currentRev: failed.currentRev } : {}),
      /** Without transactions, the writes before the failure were applied. */
      applied: result.results.filter((entry) => entry.ok).map((entry) => entry.id),
    },
  })
}

export function revConflict(id: string, ifRev: string, currentRev: string): VandraError {
  return new VandraError(
    'conflict',
    `"${id}" has changed: expected revision ${ifRev}, found ${currentRev}.`,
    {
      details: { id, ifRev, currentRev },
    },
  )
}

export interface Referrer {
  id: string
  type: string
  perspective: Perspective
}

/**
 * Documents that hold a reference to `id` that is not weak. Published copies
 * are always looked at. Draft copies are included on request, for a write
 * that removes the target altogether.
 */
export async function referrersOf(
  ctx: OperationContext,
  id: string,
  options: { drafts: boolean; ignore?: ReadonlySet<string> },
): Promise<Referrer[]> {
  const found: Referrer[] = []
  const perspectives: Perspective[] =
    options.drafts && ctx.capabilities.drafts ? ['published', 'draft'] : ['published']
  const consider = (doc: StoredDocument, perspective: Perspective) => {
    if (doc._id === id || options.ignore?.has(doc._id)) return
    if (collectReferences(ctx.schema, doc).some((ref) => ref.id === id && !ref.weak))
      found.push({ id: doc._id, type: doc._type, perspective })
  }
  for (const perspective of perspectives) {
    // The engine's index keeps the reference edges, so only the documents
    // that point here are looked at. Its `draft` view shows the published
    // copy where there is no draft, and those were counted already.
    const indexed = await ctx.engine.referencing(id, perspective)
    if (indexed) {
      for (const { doc, draft } of indexed)
        if (draft === (perspective === 'draft')) consider(doc, perspective)
    } else for await (const doc of ctx.store.list(null, { perspective })) consider(doc, perspective)
  }
  return found
}

/** Refuse a removal that would leave references dangling, unless forced. */
export async function assertUnreferenced(
  ctx: OperationContext,
  id: string,
  what: 'delete' | 'unpublish',
  options: { drafts: boolean; force: boolean | undefined },
): Promise<void> {
  if (options.force) return
  const referrers = await referrersOf(ctx, id, { drafts: options.drafts })
  if (referrers.length === 0) return
  const names = referrers
    .slice(0, 5)
    .map((r) => `"${r.id}"`)
    .join(', ')
  const more = referrers.length > 5 ? ` and ${referrers.length - 5} more` : ''
  throw new VandraError(
    'conflict',
    `Cannot ${what} "${id}": it is referenced by ${names}${more}. Remove those references, or repeat with force: true to leave them dangling.`,
    { details: { id, reason: 'referenced', referrers } },
  )
}
