/**
 * `vandra migrate` (spec sections 09 and 11): run the content migrations in
 * `migrations/` that have not run, in file order. It is the CLI around core's
 * `runMigrations`, which checks every changed copy before writing anything
 * and records each migration in a `vandra.migration` document. `--dry-run`
 * prints the diffs and writes nothing; `--status` lists what has run.
 */
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import {
  type AnyConfig,
  isMigration,
  type MigrateReport,
  type Migration,
  type MigrationChange,
  type MigrationRecord,
  migrationStatus,
  runMigrations,
} from '@vandra/core'
import { describeError, Failed, type Io, plural, UsageError } from '../io.js'
import { importConfigModule, type ModuleImporter, type Project } from '../project.js'

/** The folder migrations are read from, relative to the project folder. */
export const MIGRATIONS_DIR = 'migrations'

const EXTENSIONS = ['.ts', '.mts', '.js', '.mjs']

/** The migration files in a folder, in the order they run: by file name. */
export async function migrationFiles(dir: string): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names
    .filter(
      (name) =>
        EXTENSIONS.includes(path.extname(name)) &&
        !name.endsWith('.d.ts') &&
        !name.startsWith('.') &&
        !name.startsWith('_') &&
        !/\.(test|spec)\.[mc]?[jt]s$/.test(name),
    )
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => path.join(dir, name))
}

/** Load each file's default export, which must be made with `defineMigration`. */
export async function loadMigrations(
  files: readonly string[],
  importModule: ModuleImporter = importConfigModule,
): Promise<Migration[]> {
  const migrations: Migration[] = []
  for (const file of files) {
    let module: unknown
    try {
      module = await importModule(file)
    } catch (error) {
      throw new UsageError(`${path.basename(file)} could not be loaded: ${describeError(error)}`)
    }
    const value =
      typeof module === 'object' && module !== null && 'default' in module
        ? (module as { default: unknown }).default
        : module
    if (!isMigration(value))
      throw new UsageError(
        `${path.basename(file)} must export a migration as its default export: export default defineMigration({ name, types, up }).`,
      )
    migrations.push(value)
  }
  return migrations
}

export interface MigrateOptions {
  dryRun?: boolean
  status?: boolean
  json?: boolean
  importModule?: ModuleImporter
}

function short(value: unknown): string {
  const text = value === undefined ? 'undefined' : JSON.stringify(value)
  return text.length > 120 ? `${text.slice(0, 117)}...` : text
}

/**
 * The fields a change touches, as `- path: before` and `+ path: after` lines.
 * System fields are left out: every changed copy gets a new `_updatedAt`.
 */
export function diffLines(before: unknown, after: unknown, at: string[] = []): string[] {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    return keys
      .filter((key) => at.length > 0 || !key.startsWith('_'))
      .flatMap((key) => diffLines(before[key], after[key], [...at, key]))
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  const where = at.join('.')
  return [
    ...(before === undefined ? [] : [`- ${where}: ${short(before)}`]),
    ...(after === undefined ? [] : [`+ ${where}: ${short(after)}`]),
  ]
}

function describeRecord(record: MigrationRecord): string {
  return `on ${record.appliedAt} by ${record.appliedBy}, ${plural(record.changed, 'copy', 'copies')} changed`
}

function changed(changes: readonly MigrationChange[]): string {
  const documents = new Set(changes.map((change) => change.id)).size
  return changes.length
    ? `${plural(changes.length, 'copy', 'copies')} of ${plural(documents, 'document')}`
    : 'no documents'
}

/** Print a report the way `vandra migrate` does. */
export function printMigrateReport(report: MigrateReport, io: Io): void {
  const failed = report.migrations.find((m) => m.status === 'failed')
  for (const outcome of report.migrations) {
    switch (outcome.status) {
      case 'done':
        io.out(`${outcome.name}: already applied ${describeRecord(outcome.record!)}.`)
        break
      case 'applied':
        io.out(`Applied ${outcome.name}: changed ${changed(outcome.changes)}.`)
        break
      case 'would-apply':
        io.out(`Would apply ${outcome.name}: would change ${changed(outcome.changes)}.`)
        for (const change of outcome.changes) {
          io.out(`  ${change.type} ${change.id} (${change.perspective})`)
          for (const line of diffLines(change.before, change.after)) io.out(`    ${line}`)
        }
        break
      case 'failed':
        io.err(`${outcome.name} cannot run, so nothing was written for it:`)
        for (const problem of outcome.problems) {
          io.err(`  ${problem.id} (${problem.perspective}): ${problem.message}`)
          for (const issue of problem.issues ?? [])
            io.err(`    ${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`)
        }
        break
      case 'blocked':
        io.err(`${outcome.name}: not tried, because ${failed?.name ?? 'an earlier migration'} cannot run.`)
        break
    }
    for (const warning of outcome.warnings) io.err(`  Warning: ${warning}`)
  }
}

export async function runMigrateCommand(
  config: AnyConfig,
  migrations: readonly Migration[],
  options: { dryRun?: boolean } = {},
): Promise<MigrateReport> {
  return runMigrations({ schema: config.schema, store: config.store }, migrations, {
    dryRun: options.dryRun ?? false,
  })
}

export async function migrate(project: Project, io: Io, options: MigrateOptions = {}): Promise<void> {
  if (options.status && options.dryRun) throw new UsageError('Pass --status or --dry-run, not both.')
  const dir = path.join(project.dir, MIGRATIONS_DIR)
  const migrations = await loadMigrations(await migrationFiles(dir), options.importModule)

  if (options.status) {
    const status = await migrationStatus(project.config, migrations)
    if (options.json) {
      io.out(JSON.stringify(status, null, 2))
      return
    }
    if (!status.length) io.out(`No migrations in ${MIGRATIONS_DIR}/.`)
    for (const entry of status)
      io.out(
        entry.record ? `applied  ${entry.name} ${describeRecord(entry.record)}` : `pending  ${entry.name}`,
      )
    return
  }

  if (!migrations.length) {
    if (options.json)
      io.out(JSON.stringify({ ok: true, dryRun: options.dryRun ?? false, migrations: [] }, null, 2))
    else io.out(`No migrations to run: ${MIGRATIONS_DIR}/ has none.`)
    return
  }

  const report = await runMigrateCommand(project.config, migrations, { dryRun: options.dryRun ?? false })
  if (options.json) io.out(JSON.stringify(report, null, 2))
  else {
    printMigrateReport(report, io)
    const pending = report.migrations.filter((m) => m.status !== 'done').length
    if (report.ok && pending === 0) io.out('Nothing to run: every migration has been applied.')
    if (report.ok && report.dryRun && pending > 0) io.out('Dry run: nothing was written.')
  }
  if (!report.ok) throw new Failed('a migration cannot run')
}
