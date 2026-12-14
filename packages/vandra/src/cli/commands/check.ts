/**
 * `vandra check` (spec sections 03, 06, 09 and 11): validate the schema and
 * every document, and report drift, duplicate ids, dangling references and
 * unpublished drafts. Exits non-zero when it finds errors, so it can gate CI.
 */
import {
  type AnyConfig,
  ASSET_TYPE,
  assetKey,
  type IssuePath,
  type Perspective,
  type StoredDocument,
  storeLookups,
  type ValidationIssue,
  validateDocument,
} from '@vandra/core'
import { describeError, Failed, type Io, plural } from '../io.js'
import type { Project } from '../project.js'

export type ProblemKind =
  /** The store's own folders or tables are unsound, such as two files with one id. */
  | 'store'
  /** A document no longer fits the schema. */
  | 'drift'
  /** A reference to a document that does not exist. */
  | 'dangling_reference'
  /** A published document refers to one that is only a draft. */
  | 'unpublished_reference'
  /** An asset document whose file the asset store does not have: a broken image once deployed. */
  | 'missing_asset_file'
  /** A file in the asset store that no asset document points at, such as one left by a failed upload. */
  | 'unused_asset_file'
  /**
   * A published asset whose file the asset store still keeps private, so the
   * site cannot serve it. `vandra check --fix` makes the file public.
   */
  | 'unpublished_asset_file'

export interface Problem {
  kind: ProblemKind
  message: string
  id?: string
  type?: string
  perspective?: Perspective
  path?: IssuePath
  rule?: string
  files?: string[]
}

export interface DraftInfo {
  id: string
  type: string
  /** Whether the draft passes the validation a publish runs. */
  publishable: boolean
}

export interface CheckReport {
  ok: boolean
  /** Problems `--fix` repaired. They are not in `errors` or `warnings`. */
  fixed: Problem[]
  documents: { published: number; drafts: number }
  errors: Problem[]
  warnings: Problem[]
  drafts: DraftInfo[]
}

interface StoreWithCheck {
  check(): Promise<Array<{ kind: string; message: string; files?: string[]; id?: string }>>
}

function hasCheck(store: unknown): store is StoreWithCheck {
  return typeof (store as Partial<StoreWithCheck>).check === 'function'
}

function kindOf(issue: ValidationIssue): ProblemKind {
  if (issue.rule === 'reference_missing') return 'dangling_reference'
  if (issue.rule === 'reference_unpublished') return 'unpublished_reference'
  return 'drift'
}

function problemsOf(doc: StoredDocument, perspective: Perspective, issues: ValidationIssue[]): Problem[] {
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

async function collect(
  config: AnyConfig,
  perspective: Perspective,
  report: CheckReport,
): Promise<StoredDocument[] | null> {
  const docs: StoredDocument[] = []
  try {
    for await (const doc of config.store.list(null, { perspective })) docs.push(doc)
  } catch (error) {
    // The store refuses to list, for example because of an id collision. Its
    // own check has usually said why already.
    if (!report.errors.some((problem) => problem.kind === 'store'))
      report.errors.push({ kind: 'store', message: describeError(error) })
    return null
  }
  return docs
}

function keyOf(doc: StoredDocument): string | undefined {
  if (doc._type !== ASSET_TYPE || typeof doc.hash !== 'string') return undefined
  return assetKey(doc.hash, typeof doc.filename === 'string' ? doc.filename : undefined)
}

async function hasFile(config: AnyConfig, key: string): Promise<boolean> {
  const body = await config.assets!.get(key)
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
  config: AnyConfig,
  docs: Array<{ doc: StoredDocument; perspective: Perspective }>,
  report: CheckReport,
  fix: boolean,
): Promise<void> {
  if (!config.assets) return
  const assets = config.assets
  const used = new Set<string>()
  const checked = new Map<string, boolean>()
  const publicChecked = new Set<string>()
  for (const { doc, perspective } of docs) {
    const key = keyOf(doc)
    if (key === undefined) continue
    used.add(key)
    if (!checked.has(key)) checked.set(key, await hasFile(config, key))
    if (checked.get(key)) {
      // A published asset on a staging store must have its file public.
      if (
        perspective !== 'published' ||
        !assets.capabilities.staging ||
        !assets.isPublished ||
        !assets.publish ||
        publicChecked.has(key)
      )
        continue
      publicChecked.add(key)
      if (await assets.isPublished(key)) continue
      const problem: Problem = {
        kind: 'unpublished_asset_file',
        message: `The asset is published, but its file ${key} is still in staging, so the site cannot serve it. Run \`vandra check --fix\` to make it public.`,
        id: doc._id,
        type: doc._type,
        perspective,
        files: [key],
      }
      if (fix) {
        try {
          await assets.publish(key)
          report.fixed.push({ ...problem, message: `Made the file ${key} public.` })
          continue
        } catch (error) {
          problem.message += ` The fix failed: ${describeError(error)}`
        }
      }
      report.errors.push(problem)
      continue
    }
    const problem: Problem = {
      kind: 'missing_asset_file',
      message: `The file ${key} is not in the asset store.`,
      id: doc._id,
      type: doc._type,
      perspective,
      files: [key],
    }
    ;(perspective === 'published' ? report.errors : report.warnings).push(problem)
  }
  if (!config.assets.keys) return
  const unused: string[] = []
  for await (const key of config.assets.keys()) if (!used.has(key)) unused.push(key)
  for (const key of unused.sort())
    report.warnings.push({
      kind: 'unused_asset_file',
      message: `No asset document points at ${key}.`,
      files: [key],
    })
}

/** Run every check and return what was found. Prints nothing. */
export async function runCheck(config: AnyConfig, options: { fix?: boolean } = {}): Promise<CheckReport> {
  const report: CheckReport = {
    ok: true,
    fixed: [],
    documents: { published: 0, drafts: 0 },
    errors: [],
    warnings: [],
    drafts: [],
  }
  const { store, schema } = config

  if (hasCheck(store))
    for (const problem of await store.check())
      report.errors.push({
        kind: 'store',
        message: problem.message,
        ...(problem.id ? { id: problem.id } : {}),
        ...(problem.files ? { files: problem.files } : {}),
      })

  const lookups = storeLookups(store)
  const seen: Array<{ doc: StoredDocument; perspective: Perspective }> = []
  let listed = true
  const published = await collect(config, 'published', report)
  if (!published) listed = false
  if (published) {
    for (const doc of published) seen.push({ doc, perspective: 'published' })
    report.documents.published = published.length
    for (const doc of published) {
      // Published content must pass what a publish checks.
      const result = await validateDocument(schema, doc, { level: 'complete', lookups })
      report.errors.push(...problemsOf(doc, 'published', result.issues))
    }
  }

  if (store.capabilities.drafts) {
    const drafts = await collect(config, 'draft', report)
    if (!drafts) listed = false
    if (drafts) {
      for (const doc of drafts) seen.push({ doc, perspective: 'draft' })
      report.documents.drafts = drafts.length
      for (const doc of drafts) {
        // Drafts are working copies that are never deployed, so what is wrong
        // with them is a warning. Structural issues are the ones that also
        // block saving the draft again.
        const result = await validateDocument(schema, doc, { level: 'complete', lookups })
        const structural = result.issues.filter((issue) => issue.level === 'structural')
        report.warnings.push(...problemsOf(doc, 'draft', structural))
        report.drafts.push({ id: doc._id, type: doc._type, publishable: result.ok })
      }
    }
  }

  // Without every document, any file could look unused.
  if (listed) await checkAssetFiles(config, seen, report, options.fix ?? false)

  report.ok = report.errors.length === 0
  return report
}

function where(problem: Problem): string {
  const name = problem.type && problem.id ? `${problem.type}/${problem.id}` : (problem.id ?? '')
  const draft = problem.perspective === 'draft' ? ' (draft)' : ''
  const at = problem.path?.length ? ` at ${problem.path.join('.')}` : ''
  return name ? `${name}${draft}${at}: ` : ''
}

const HEADINGS: Record<ProblemKind, string> = {
  store: 'Store',
  drift: 'Documents that do not fit the schema',
  dangling_reference: 'Dangling references',
  unpublished_reference: 'References to unpublished documents',
  missing_asset_file: 'Asset files that are missing',
  unused_asset_file: 'Asset files no document uses',
  unpublished_asset_file: 'Published assets whose file is still in staging',
}

function printProblems(io: Io, label: string, problems: Problem[]): void {
  if (!problems.length) return
  io.out('')
  io.out(`${label} (${problems.length})`)
  for (const kind of Object.keys(HEADINGS) as ProblemKind[]) {
    const group = problems.filter((problem) => problem.kind === kind)
    if (!group.length) continue
    io.out(`  ${HEADINGS[kind]}`)
    for (const problem of group) {
      io.out(`    ${where(problem)}${problem.message}`)
      for (const file of problem.files ?? []) io.out(`      ${file}`)
    }
  }
}

export function printReport(io: Io, report: CheckReport): void {
  const { published, drafts } = report.documents
  io.out(`Checked ${plural(published, 'published document')} and ${plural(drafts, 'draft')}.`)
  printProblems(io, 'Fixed', report.fixed)
  printProblems(io, 'Errors', report.errors)
  printProblems(io, 'Warnings', report.warnings)
  if (report.drafts.length) {
    const blocked = report.drafts.filter((draft) => !draft.publishable).length
    io.out('')
    io.out(
      `${plural(report.drafts.length, 'draft')} waiting to be published` +
        (blocked ? `, ${blocked} of them not yet valid enough to publish.` : '.') +
        ' Run `vandra publish --all` to publish the valid ones.',
    )
  }
  io.out('')
  io.out(report.ok ? 'No errors.' : `${plural(report.errors.length, 'error')}.`)
}

export async function check(
  project: Project,
  io: Io,
  options: { json?: boolean; fix?: boolean },
): Promise<void> {
  const report = await runCheck(project.config, { fix: options.fix ?? false })
  if (options.json) io.out(JSON.stringify(report, null, 2))
  else printReport(io, report)
  if (!report.ok) throw new Failed('vandra check found errors.')
}
