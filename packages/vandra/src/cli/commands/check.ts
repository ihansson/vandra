/**
 * `vandra check` (spec sections 03, 06, 09 and 11): validate the schema and
 * every document, and report drift, duplicate ids, dangling references and
 * unpublished drafts. Exits non-zero when it finds errors, so it can gate CI.
 */
import {
  type AnyConfig,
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

/** Run every check and return what was found. Prints nothing. */
export async function runCheck(config: AnyConfig): Promise<CheckReport> {
  const report: CheckReport = {
    ok: true,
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
  const published = await collect(config, 'published', report)
  if (published) {
    report.documents.published = published.length
    for (const doc of published) {
      // Published content must pass what a publish checks.
      const result = await validateDocument(schema, doc, { level: 'complete', lookups })
      report.errors.push(...problemsOf(doc, 'published', result.issues))
    }
  }

  if (store.capabilities.drafts) {
    const drafts = await collect(config, 'draft', report)
    if (drafts) {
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

export async function check(project: Project, io: Io, options: { json?: boolean }): Promise<void> {
  const report = await runCheck(project.config)
  if (options.json) io.out(JSON.stringify(report, null, 2))
  else printReport(io, report)
  if (!report.ok) throw new Failed('vandra check found errors.')
}
