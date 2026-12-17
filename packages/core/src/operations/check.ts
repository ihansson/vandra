/**
 * `system.check` (spec sections 03, 06 and 09): validate every document and
 * report drift, dangling references, asset files that are missing or unused,
 * and the drafts waiting to be published. It is what `vandra check` prints,
 * as an operation, so a hosted Studio and a remote agent can ask too.
 *
 * It reads the whole store, which is why it has a permission of its own. The
 * operation then leaves out of the report what the caller may not read, so a
 * token limited to some types learns nothing about the others. `checkStore`
 * itself, which the CLI calls, reports everything.
 */
import { assetKeyOf } from '../asset-urls.js'
import { ASSET_TYPE, type Perspective, type StoredDocument } from '../document.js'
import { MIGRATION_TYPE } from '../migrations/index.js'
import type { AnySchema } from '../schema/schema.js'
import type { AssetStore, DocumentStore } from '../store.js'
import { type IssuePath, type ValidationIssue, validateDocument } from '../validation/index.js'
import { indexedLookups } from '../validation/lookups.js'
import { defineOperation } from './define.js'
import { readableIds, workingPerspective } from './documents/shared.js'
import { s } from './input.js'

/** Running the whole-store check. */
export const SYSTEM_CHECK = 'system.check'

export type CheckProblemKind =
  /** The store's own folders or tables are unsound, such as two files with one id. */
  | 'store'
  /** A document no longer fits the schema. */
  | 'drift'
  /** A reference to a document that does not exist. */
  | 'dangling_reference'
  /** A published document refers to one that is only a draft. */
  | 'unpublished_reference'
  /** An asset document whose file the asset store does not have. */
  | 'missing_asset_file'
  /** A file in the asset store that no asset document points at. */
  | 'unused_asset_file'
  /** A published asset whose file the asset store still keeps private. */
  | 'unpublished_asset_file'

export interface CheckProblem {
  kind: CheckProblemKind
  message: string
  id?: string
  type?: string
  perspective?: Perspective
  path?: IssuePath
  rule?: string
  /** Files in the store or asset store keys, by kind. */
  files?: string[]
}

export interface CheckDraft {
  id: string
  type: string
  /** Whether the draft passes the validation a publish runs. */
  publishable: boolean
}

export interface CheckReport {
  /** True when there are no errors. Warnings do not count. */
  ok: boolean
  documents: { published: number; drafts: number }
  errors: CheckProblem[]
  warnings: CheckProblem[]
  drafts: CheckDraft[]
}

function kindOf(issue: ValidationIssue): CheckProblemKind {
  if (issue.rule === 'reference_missing') return 'dangling_reference'
  if (issue.rule === 'reference_unpublished') return 'unpublished_reference'
  return 'drift'
}

function problemsOf(
  doc: StoredDocument,
  perspective: Perspective,
  issues: ValidationIssue[],
): CheckProblem[] {
  return issues.map((issue) => ({
    kind: kindOf(issue),
    message: issue.message,
    id: doc._id,
    type: doc._type,
    perspective,
    path: issue.path,
    rule: issue.rule,
  }))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function hasFile(assets: AssetStore, key: string): Promise<boolean> {
  const body = await assets.get(key)
  if (!body) return false
  await body.cancel().catch(() => {})
  return true
}

/**
 * Compare the asset documents with the asset store's files. A published
 * asset with no file is an error, a draft one a warning, and a file nothing
 * points at a warning. Unused files are only found when the store can list
 * its keys.
 */
async function checkAssetFiles(
  assets: AssetStore,
  docs: Array<{ doc: StoredDocument; perspective: Perspective }>,
  report: CheckReport,
): Promise<void> {
  const used = new Set<string>()
  const present = new Map<string, boolean>()
  const publicChecked = new Set<string>()
  for (const { doc, perspective } of docs) {
    if (doc._type !== ASSET_TYPE || typeof doc.hash !== 'string') continue
    const key = assetKeyOf(doc)
    used.add(key)
    if (!present.has(key)) present.set(key, await hasFile(assets, key))
    const where = { id: doc._id, type: doc._type, perspective, files: [key] }
    if (!present.get(key)) {
      ;(perspective === 'published' ? report.errors : report.warnings).push({
        kind: 'missing_asset_file',
        message: `The file ${key} is not in the asset store.`,
        ...where,
      })
      continue
    }
    // A published asset on a staging store must have its file public.
    if (perspective !== 'published' || !assets.capabilities.staging || !assets.isPublished) continue
    if (publicChecked.has(key)) continue
    publicChecked.add(key)
    if (await assets.isPublished(key)) continue
    report.errors.push({
      kind: 'unpublished_asset_file',
      message: `The asset is published, but its file ${key} is still kept private, so the site cannot serve it.`,
      ...where,
    })
  }
  if (!assets.keys) return
  const unused: string[] = []
  for await (const key of assets.keys()) if (!used.has(key)) unused.push(key)
  for (const key of unused.sort())
    report.warnings.push({
      kind: 'unused_asset_file',
      message: `No asset document points at ${key}.`,
      files: [key],
    })
}

/**
 * Check a whole store against a schema. Published copies must pass what a
 * publish checks, so their issues are errors. Drafts are working copies, so
 * only their structural issues are listed, as warnings.
 */
export async function checkStore(config: {
  schema: AnySchema
  store: DocumentStore
  assets?: AssetStore | undefined
}): Promise<CheckReport> {
  const { schema, store, assets } = config
  const report: CheckReport = {
    ok: true,
    documents: { published: 0, drafts: 0 },
    errors: [],
    warnings: [],
    drafts: [],
  }

  if (store.check)
    for (const problem of await store.check())
      report.errors.push({
        kind: 'store',
        message: problem.message,
        ...(problem.id ? { id: problem.id } : {}),
        ...(problem.files ? { files: problem.files } : {}),
      })

  const collect = async (perspective: Perspective): Promise<StoredDocument[] | null> => {
    const docs: StoredDocument[] = []
    try {
      // Migration records are core's own bookkeeping, not content.
      for await (const doc of store.list(null, { perspective }))
        if (doc._type !== MIGRATION_TYPE) docs.push(doc)
    } catch (error) {
      // The store refuses to list, for example because of an id collision.
      // Its own check has usually said why already.
      if (!report.errors.some((problem) => problem.kind === 'store'))
        report.errors.push({ kind: 'store', message: messageOf(error) })
      return null
    }
    return docs
  }

  const seen: Array<{ doc: StoredDocument; perspective: Perspective }> = []
  let listed = true
  const published = await collect('published')
  if (!published) listed = false
  // One index of the published documents answers every uniqueness question of the run.
  const lookups = indexedLookups(store, published ?? undefined)
  for (const doc of published ?? []) {
    seen.push({ doc, perspective: 'published' })
    const result = await validateDocument(schema, doc, { level: 'complete', lookups })
    report.errors.push(...problemsOf(doc, 'published', result.issues))
  }
  report.documents.published = published?.length ?? 0

  if (store.capabilities.drafts) {
    const drafts = await collect('draft')
    if (!drafts) listed = false
    for (const doc of drafts ?? []) {
      seen.push({ doc, perspective: 'draft' })
      const result = await validateDocument(schema, doc, { level: 'complete', lookups })
      const structural = result.issues.filter((issue) => issue.level === 'structural')
      report.warnings.push(...problemsOf(doc, 'draft', structural))
      report.drafts.push({ id: doc._id, type: doc._type, publishable: result.ok })
    }
    report.documents.drafts = drafts?.length ?? 0
  }

  // Without every document, any file could look unused.
  if (listed && assets) await checkAssetFiles(assets, seen, report)

  report.ok = report.errors.length === 0
  return report
}

export const check = defineOperation({
  name: 'system.check',
  description:
    'Check every document against the schema and report what is wrong: documents that no longer fit, dangling references, references from published documents to unpublished ones, asset files that are missing, unused or still private, and the drafts waiting to be published. Reads the whole store, so it can be slow on a large one.',
  input: s.object({}),
  output: s.custom<CheckReport>({
    jsonSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean', description: 'True when there are no errors.' },
        documents: { type: 'object' },
        errors: { type: 'array' },
        warnings: { type: 'array' },
        drafts: { type: 'array' },
      },
      required: ['ok', 'documents', 'errors', 'warnings', 'drafts'],
    },
  }),
  permission: SYSTEM_CHECK,
  mutates: false,
  idempotent: true,
  // The report names drafts and quotes what is wrong with them.
  readsDrafts: true,
  async run(ctx) {
    const report = await checkStore({ schema: ctx.schema, store: ctx.store, assets: ctx.assets })
    // What the report says about a document is for those who may read the document.
    const named = [...report.errors, ...report.warnings, ...report.drafts].flatMap((entry) =>
      entry.id !== undefined && entry.type !== undefined ? [{ _id: entry.id, _type: entry.type }] : [],
    )
    const readable = await readableIds(ctx, named as StoredDocument[], workingPerspective(ctx))
    // A problem with no type is about the store itself, not about one document's content.
    const mine = <T extends { id?: string; type?: string }>(list: T[]) =>
      list.filter((entry) => entry.id === undefined || entry.type === undefined || readable.has(entry.id))
    const errors = mine(report.errors)
    return {
      ...report,
      ok: errors.length === 0,
      errors,
      warnings: mine(report.warnings),
      drafts: mine(report.drafts),
    }
  },
})
