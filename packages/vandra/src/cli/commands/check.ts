/**
 * `vandra check` (spec sections 03, 06, 09 and 11): validate the schema and
 * every document, and report drift, duplicate ids, dangling references and
 * unpublished drafts. Exits non-zero when it finds errors, so it can gate CI.
 */
import { type AnyConfig, type CheckProblem, type CheckProblemKind, checkStore } from '@vandra/core'
import { describeError, describePath, Failed, type Io, plural } from '../io.js'
import type { Project } from '../project.js'
import { upgradeStore } from './migrate.js'

/** The kinds of problem core's `checkStore` reports, the same as `system.check`. */
export type ProblemKind = CheckProblemKind

export type Problem = CheckProblem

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

const FIX_HINT = ' Run `vandra check --fix` to make it public.'

/**
 * Run every check and return what was found. Prints nothing. The checks are
 * core's `checkStore`, which `system.check` runs too, so the CLI and a
 * hosted Studio report the same things. `--fix` is the CLI's own: it makes
 * public the files of published assets that are still in staging.
 */
export async function runCheck(config: AnyConfig, options: { fix?: boolean } = {}): Promise<CheckReport> {
  const found = await checkStore(config)
  const report: CheckReport = { ...found, fixed: [], errors: [] }
  const assets = config.assets
  const canFix = Boolean(assets?.capabilities.staging && assets.publish)
  for (const problem of found.errors) {
    if (problem.kind !== 'unpublished_asset_file' || !canFix) {
      report.errors.push(problem)
      continue
    }
    const key = problem.files?.[0]
    if (options.fix && key !== undefined) {
      try {
        await assets!.publish!(key)
        report.fixed.push({ ...problem, message: `Made the file ${key} public.` })
        continue
      } catch (error) {
        report.errors.push({
          ...problem,
          message: `${problem.message} The fix failed: ${describeError(error)}`,
        })
        continue
      }
    }
    report.errors.push({ ...problem, message: problem.message + FIX_HINT })
  }
  report.ok = report.errors.length === 0
  return report
}

function where(problem: Problem): string {
  const name = problem.type && problem.id ? `${problem.type}/${problem.id}` : (problem.id ?? '')
  const draft = problem.perspective === 'draft' ? ' (draft)' : ''
  const at = problem.path?.length ? ` at ${describePath(problem.path)}` : ''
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
  else {
    printReport(io, report)
    // Files an older Vandra wrote read fine, but say so, as nothing else would.
    const old = await upgradeStore(project.config, { dryRun: true })
    if (old.length)
      io.out(
        `\n${plural(old.length, 'file')} written by an older version of Vandra still hold _updatedAt and _updatedBy. ` +
          'Run `vandra migrate` to bring them up to date.',
      )
  }
  if (!report.ok) throw new Failed('vandra check found errors.')
}
