import type { StoredDocument } from '../../document.js'
import { type ErrorShape, isVandraError, VandraError } from '../../errors.js'
import { applyPatch } from '../../patch/index.js'
import type { Patch, PatchStep } from '../../patch.js'
import type { RichTextFormat } from '../../rich-text/index.js'
import type { Mutation } from '../../store.js'
import { type ValidationIssue, validateDocument } from '../../validation/index.js'
import { defineOperation, type OperationContext } from '../define.js'
import { s } from '../input.js'
import { insertDefaults, toStoredForm } from '../walk.js'
import { buildNewDocument } from './create.js'
import { incomingFields, incomingSteps, outgoing, richTextInput } from './markdown.js'
import {
  documentOutput,
  dryRunInput,
  expectedTypeInput,
  fieldsInput,
  idInput,
  issuesOutput,
  patchStepsInput,
  warningsOutput,
} from './schemas.js'
import {
  assertAssetFileKept,
  assertType,
  loadForWrite,
  stamp,
  validateForWrite,
  workingPerspective,
  writeFailure,
  writeLevel,
} from './shared.js'

const ifRevInput = () =>
  s
    .string()
    .optional()
    .describe(
      'The revision you last saw. If the document has moved on, the patch still applies when every step carries an expect that holds. Without ifRev, a step that carries expect is applied only if the expectation holds, and a step without one is last-writer-wins. A Markdown value for a whole rich text field that already has content needs ifRev.',
    )

interface Prepared {
  document: StoredDocument
  merged: boolean
  changed: boolean
  issues: ValidationIssue[]
  warnings: ValidationIssue[]
  /** Absent when the patch changes nothing. */
  mutation?: Mutation
  /** The steps applied: the patch's own, or what its Markdown came to. */
  steps: PatchStep[]
}

/**
 * Apply a patch to the working copy and check the result, without writing.
 * On a store with drafts the working copy is the draft. When there is none,
 * one is started from the published copy, whose revision becomes `_baseRev`.
 */
/** A patch, and the type its caller expects the document to be. */
type TypedPatch = Patch & { type?: string }

async function prepare(ctx: OperationContext, patch: TypedPatch, format?: RichTextFormat): Promise<Prepared> {
  const copies = await loadForWrite(ctx, patch.id)
  const current = copies.current!
  assertType(current, patch.type)
  const steps = insertDefaults(ctx.schema, current, await incomingSteps(ctx, current, patch, format))
  const outcome = applyPatch(current, { ...patch, patch: steps })
  if (!outcome.changed) {
    const result = await validateDocument(ctx.schema, current, { level: 'complete', lookups: ctx.lookups })
    return {
      document: current,
      merged: outcome.merged,
      changed: false,
      issues: result.issues,
      warnings: result.warnings,
      steps,
    }
  }
  let doc = stamp(ctx, toStoredForm(ctx.schema, outcome.document))
  assertAssetFileKept(current, doc)
  let mutation: Mutation
  if (ctx.capabilities.drafts && !copies.draft) {
    doc = { ...doc, _baseRev: current._rev }
    mutation = { op: 'create', doc, perspective: 'draft' }
  } else {
    mutation = { op: 'replace', doc, perspective: workingPerspective(ctx), ifRev: current._rev }
  }
  ctx.access.assertWrite(ctx.operation, { id: doc._id, type: doc._type, stored: current, proposed: doc })
  const { issues, warnings } = await validateForWrite(ctx, doc, writeLevel(ctx))
  return { document: doc, merged: outcome.merged, changed: true, issues, warnings, mutation, steps }
}

/** How often a patch is applied again when another write lands between the read and the write. */
const ATTEMPTS = 4

async function patchOne(
  ctx: OperationContext,
  patch: TypedPatch,
  dryRun: boolean | undefined,
  format?: RichTextFormat,
) {
  for (let attempt = 1; ; attempt++) {
    const prepared = await prepare(ctx, patch, format)
    const { mutation, issues, warnings, merged, changed } = prepared
    let document = prepared.document
    if (mutation && !dryRun) {
      const result = await ctx.write([mutation], { patches: { [patch.id]: prepared.steps } })
      const first = result.results[0]
      if (!result.ok || !first?.ok) {
        // Someone wrote in between. Read again and let the merge rules decide.
        const raced = first && !first.ok && (first.code === 'conflict' || first.code === 'already_exists')
        if (raced && attempt < ATTEMPTS) continue
        throw writeFailure(result, ctx.operation)
      }
      document = { ...document, _rev: first.rev ?? '' }
      ctx.emit('document.updated', document, document._rev)
    }
    document = await outgoing(ctx, document, format)
    return { document, merged, changed, incomplete: issues.length > 0, issues, warnings }
  }
}

export const patch = defineOperation({
  name: 'documents.patch',
  description:
    'Change fields of one document with a list of small steps (set, unset, insert, move, remove). Array items are addressed by _key. The change goes to the draft. If there is none, one is started from the published copy. Give each set and unset the value it expects to replace, and each remove the item it expects to take out, so that the change merges with concurrent edits instead of overwriting them. An expect is checked whenever the document may have changed, with or without ifRev. An inserted item gets its field defaults.',
  input: s.object({
    id: idInput(),
    type: expectedTypeInput(),
    ifRev: ifRevInput(),
    patch: patchStepsInput,
    richText: richTextInput(),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    document: documentOutput,
    merged: s.boolean().describe('True when the patch was applied on top of a newer revision than ifRev.'),
    changed: s.boolean().describe('False when every step was already in place.'),
    incomplete: s.boolean(),
    issues: issuesOutput.describe('What is left before the document can be published.'),
    warnings: warningsOutput(),
  }),
  permission: 'documents.patch',
  mutates: true,
  readsDrafts: true,
  run: (ctx, input) =>
    patchOne(
      ctx,
      {
        id: input.id,
        patch: input.patch,
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.ifRev !== undefined ? { ifRev: input.ifRev } : {}),
      },
      input.dryRun,
      input.richText,
    ),
})

function errorShape(error: unknown): ErrorShape {
  if (isVandraError(error)) return error.toJSON()
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) }
}

export const patchMany = defineOperation({
  name: 'documents.patchMany',
  description:
    'Apply patches to many documents in one call. On a store with transactions it is all or nothing: if any patch fails, none is applied and the call fails. Otherwise each patch is applied on its own and the result says which succeeded.',
  input: s.object({
    patches: s
      .array(
        s.object({ id: idInput(), type: expectedTypeInput(), ifRev: ifRevInput(), patch: patchStepsInput }),
      )
      .min(1)
      .max(500),
    richText: richTextInput(),
    dryRun: dryRunInput(),
  }),
  output: s.object({
    atomic: s.boolean().describe('True when the patches were applied as one transaction.'),
    results: s.array(
      s.object({
        id: s.string(),
        ok: s.boolean(),
        rev: s.string().optional(),
        changed: s.boolean().optional(),
        incomplete: s.boolean().optional(),
        warnings: warningsOutput().optional(),
        error: s.custom<ErrorShape>({ jsonSchema: { type: 'object' } }).optional(),
      }),
    ),
  }),
  permission: 'documents.patchMany',
  mutates: true,
  readsDrafts: true,
  async run(ctx, input) {
    const patches: TypedPatch[] = input.patches.map((entry) => ({
      id: entry.id,
      patch: entry.patch,
      ...(entry.type !== undefined ? { type: entry.type } : {}),
      ...(entry.ifRev !== undefined ? { ifRev: entry.ifRev } : {}),
    }))
    const ids = new Set<string>()
    for (const [at, entry] of patches.entries()) {
      if (ids.has(entry.id))
        throw new VandraError(
          'validation',
          `"${entry.id}" appears twice. Put all the steps for one document in one patch.`,
          { path: ['patches'], details: { id: entry.id, index: at } },
        )
      ids.add(entry.id)
    }

    if (!ctx.capabilities.transactions) {
      const results = []
      for (const entry of patches) {
        try {
          const done = await patchOne(ctx, entry, input.dryRun, input.richText)
          results.push({
            id: entry.id,
            ok: true,
            rev: done.document._rev,
            changed: done.changed,
            incomplete: done.incomplete,
            warnings: done.warnings,
          })
        } catch (error) {
          results.push({ id: entry.id, ok: false, error: errorShape(error) })
        }
      }
      return { atomic: false, results }
    }

    for (let attempt = 1; ; attempt++) {
      const prepared: Prepared[] = []
      for (const entry of patches) {
        try {
          prepared.push(await prepare(ctx, entry, input.richText))
        } catch (error) {
          if (!isVandraError(error)) throw error
          // Say which document stopped the batch.
          throw new VandraError(error.code, `${entry.id}: ${error.message}`, {
            ...(error.path ? { path: error.path } : {}),
            details: { ...error.details, id: entry.id },
          })
        }
      }
      const writing = prepared.filter((entry) => entry.mutation)
      const revs = new Map<string, string>()
      if (writing.length > 0 && !input.dryRun) {
        const result = await ctx.write(
          writing.map((entry) => entry.mutation!),
          { patches: Object.fromEntries(patches.map((entry, at) => [entry.id, prepared[at]!.steps])) },
        )
        if (!result.ok) {
          const failed = result.results.at(-1)
          const raced =
            failed && !failed.ok && (failed.code === 'conflict' || failed.code === 'already_exists')
          if (raced && attempt < ATTEMPTS) continue
          throw writeFailure(result, ctx.operation)
        }
        for (const entry of result.results)
          if (entry.ok && entry.rev !== undefined) revs.set(entry.id, entry.rev)
        for (const entry of writing)
          ctx.emit('document.updated', entry.document, revs.get(entry.document._id))
      }
      return {
        atomic: true,
        results: prepared.map((entry) => ({
          id: entry.document._id,
          ok: true,
          rev: revs.get(entry.document._id) ?? entry.document._rev,
          changed: entry.changed,
          incomplete: entry.issues.length > 0,
          warnings: entry.warnings,
        })),
      }
    }
  },
})

export const validate = defineOperation({
  name: 'documents.validate',
  description:
    'Check a new document or a patch without writing anything. Returns every issue with its path, rule and level. Structural issues block saving. Complete issues block publishing.',
  input: s.object({
    document: s
      .object({
        type: s.string(),
        id: idInput().optional(),
        locale: s.string().optional(),
        document: fieldsInput.optional(),
      })
      .optional()
      .describe('A new document, as documents.create takes it.'),
    patch: s
      .object({ id: idInput(), ifRev: ifRevInput(), patch: patchStepsInput })
      .optional()
      .describe('A patch to an existing document, as documents.patch takes it.'),
    richText: richTextInput(),
  }),
  output: s.object({
    ok: s.boolean().describe('True when the write would be accepted.'),
    publishable: s.boolean().describe('True when the result would also pass complete validation.'),
    issues: issuesOutput,
    warnings: warningsOutput(),
  }),
  permission: 'documents.validate',
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => input.patch !== undefined,
  async run(ctx, input) {
    if ((input.document === undefined) === (input.patch === undefined))
      throw new VandraError('validation', 'Give either "document" or "patch".', { path: [] })
    let doc: StoredDocument
    if (input.document) {
      const fields = await incomingFields(ctx, input.document.type, input.document.document, input.richText)
      doc = buildNewDocument(ctx, { ...input.document, document: fields })
    } else {
      const entry = input.patch!
      const copies = await loadForWrite(ctx, entry.id)
      const patch: Patch = {
        id: entry.id,
        patch: entry.patch,
        ...(entry.ifRev !== undefined ? { ifRev: entry.ifRev } : {}),
      }
      const steps = insertDefaults(
        ctx.schema,
        copies.current!,
        await incomingSteps(ctx, copies.current!, patch, input.richText),
      )
      const outcome = applyPatch(copies.current!, { ...patch, patch: steps })
      doc = toStoredForm(ctx.schema, outcome.document)
      assertAssetFileKept(copies.current!, doc)
    }
    const result = await validateDocument(ctx.schema, doc, { level: 'complete', lookups: ctx.lookups })
    const level = writeLevel(ctx)
    const blocking = result.issues.filter((issue) => level === 'complete' || issue.level === 'structural')
    return {
      ok: blocking.length === 0,
      publishable: result.ok,
      issues: result.issues,
      warnings: result.warnings,
    }
  },
})
