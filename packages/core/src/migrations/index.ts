/**
 * Content migrations (spec section 09, "Schema changes and existing
 * content"). A migration is a function from a stored document to the
 * document it should become. The runner applies it to both copies of every
 * document of its types, checks the result, and records that it ran in a
 * `vandra.migration` document, so every environment knows what it has
 * applied. `vandra migrate` is the CLI around `runMigrations`.
 */
import { type Actor, type Perspective, type StoredDocument, toDatetime } from '../document.js'
import { VandraError } from '../errors.js'
import type { AnySchema } from '../schema/schema.js'
import type { DocumentStore, Mutation } from '../store.js'
import { type ValidationIssue, validateDocument } from '../validation/index.js'
import { indexedLookups } from '../validation/lookups.js'

/** The document type migration records are stored as. It is not a schema type, so no query lists it. */
export const MIGRATION_TYPE = 'vandra.migration'
/** The id of a migration's record. */
export function migrationRecordId(name: string): string {
  return `vandra-migration-${name}`
}
/** A migration name: lowercase letters, digits, `-` and `_`, as in a file name. */
export const MIGRATION_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,99}$/
/** The actor migrations run as unless the caller names one. */
export const MIGRATION_ACTOR: Actor = Object.freeze({
  id: 'system:migrate',
  kind: 'system',
  name: 'migrate',
  claims: Object.freeze({}),
}) as Actor

/** What `up` is told besides the document. */
export interface MigrationContext {
  /** Which copy is being migrated. Each copy is migrated on its own. */
  perspective: Perspective
  schema: AnySchema
}

export interface MigrationDef {
  name: string
  /** One sentence, shown by `vandra migrate`. */
  description?: string
  /** The document types it applies to. Every one must be in the schema. */
  types: readonly string[]
  /**
   * The document it should become. Fields set to `undefined` are removed.
   * System fields (`_id`, `_type`, `_rev` and the rest) are kept from the
   * stored copy whatever is returned. Return `undefined` to leave the copy as it is.
   */
  up(
    doc: StoredDocument,
    context: MigrationContext,
  ): Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>
}

export interface Migration extends Readonly<Omit<MigrationDef, 'types'>> {
  readonly types: readonly string[]
  readonly '~vandra': 'migration'
}

export function isMigration(value: unknown): value is Migration {
  return typeof value === 'object' && value !== null && (value as Migration)['~vandra'] === 'migration'
}

/** Define a content migration. Its file is usually `migrations/<date>-<name>.ts` with the migration as default export. */
export function defineMigration(def: MigrationDef): Migration {
  const fail = (message: string): never => {
    throw new VandraError('invalid_schema', `Migration "${String(def?.name)}": ${message}`)
  }
  if (typeof def?.name !== 'string' || !MIGRATION_NAME_PATTERN.test(def.name))
    fail('the name must be lowercase letters, digits, "-" and "_", at most 100 characters.')
  if (!Array.isArray(def.types) || def.types.length === 0 || def.types.some((t) => typeof t !== 'string'))
    fail('"types" must list the document types it changes.')
  if (typeof def.up !== 'function') fail('"up" must be a function.')
  return Object.freeze({
    ...def,
    types: Object.freeze([...def.types]),
    '~vandra': 'migration' as const,
  })
}

/** Where migrations run: a schema and a store, and the query engine to tell about the writes, when there is one. */
export interface MigrationTarget {
  schema: AnySchema
  store: DocumentStore
  /** A core instance fits here. Its query engine is told which documents changed. */
  engine?: { invalidate(ids: string[]): void }
}

export interface MigrateOptions {
  /** Work out and check every change, write nothing. */
  dryRun?: boolean
  /** Recorded as `_updatedBy` and in history. Defaults to `system:migrate`. */
  actor?: Actor
  /** The clock, for tests. */
  now?: () => Date | string | number
}

/** One copy of one document that a migration changes. */
export interface MigrationChange {
  id: string
  type: string
  perspective: Perspective
  before: StoredDocument
  after: StoredDocument
}

/** Why a migration cannot run: a copy that would not pass validation, or an `up` that threw. */
export interface MigrationProblem {
  id: string
  perspective: Perspective
  message: string
  issues?: ValidationIssue[]
}

/** The record a migration leaves, as stored in its `vandra.migration` document. */
export interface MigrationRecord {
  name: string
  appliedAt: string
  appliedBy: string
  /** How many copies it changed. */
  changed: number
}

export interface MigrationOutcome {
  name: string
  /**
   * `done` ran before (see `record`), `applied` ran now, `would-apply` is a
   * dry run that would succeed, `failed` would not pass (see `problems`) and
   * wrote nothing, and `blocked` comes after a failure and was not tried.
   */
  status: 'done' | 'applied' | 'would-apply' | 'failed' | 'blocked'
  record?: MigrationRecord
  changes: MigrationChange[]
  problems: MigrationProblem[]
  /** Things that went wrong after the write and did not undo it. */
  warnings: string[]
}

export interface MigrateReport {
  /** False when a migration failed. */
  ok: boolean
  dryRun: boolean
  migrations: MigrationOutcome[]
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const other = b as unknown[]
    return a.length === other.length && a.every((item, at) => sameValue(item, other[at]))
  }
  const left = Object.keys(a)
  const right = Object.keys(b)
  return (
    left.length === right.length &&
    left.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  )
}

/** The copy `up` returned, with the stored system fields and without `undefined` fields. */
function normalise(before: StoredDocument, returned: Record<string, unknown>): StoredDocument {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(before)) if (key.startsWith('_')) out[key] = value
  for (const [key, value] of Object.entries(returned))
    if (!key.startsWith('_') && value !== undefined) out[key] = value
  return out as StoredDocument
}

function checkNames(migrations: readonly Migration[]): void {
  const seen = new Set<string>()
  for (const migration of migrations) {
    if (!isMigration(migration))
      throw new VandraError('invalid_schema', 'Every migration must be made with defineMigration.')
    if (seen.has(migration.name))
      throw new VandraError('invalid_schema', `Two migrations are named "${migration.name}".`)
    seen.add(migration.name)
  }
}

/** The records of the migrations that have run, by name. */
async function recordsOf(
  store: DocumentStore,
  migrations: readonly Migration[],
): Promise<Map<string, MigrationRecord>> {
  const found = await store.get(
    migrations.map((m) => migrationRecordId(m.name)),
    { perspective: 'published' },
  )
  const records = new Map<string, MigrationRecord>()
  found.forEach((doc, at) => {
    if (doc && doc._type === MIGRATION_TYPE) {
      const { name, appliedAt, appliedBy, changed } = doc as unknown as MigrationRecord
      records.set(migrations[at]!.name, { name, appliedAt, appliedBy, changed })
    }
  })
  return records
}

/** Which of these migrations have run, without running any. */
export async function migrationStatus(
  target: MigrationTarget,
  migrations: readonly Migration[],
): Promise<Array<{ name: string; record?: MigrationRecord }>> {
  checkNames(migrations)
  const records = await recordsOf(target.store, migrations)
  return migrations.map((m) => ({
    name: m.name,
    ...(records.has(m.name) ? { record: records.get(m.name)! } : {}),
  }))
}

/**
 * Run the migrations that have not run, in the order given (file order, for
 * the CLI). Each is applied to both copies of every document of its types,
 * each copy on its own. A published copy must pass complete validation
 * afterwards and a draft must pass structural validation. If any copy would
 * not, or `up` throws, that migration writes nothing, its problems are
 * listed, and the ones after it are not tried.
 *
 * The changed copies and the record are written in one store write, so on a
 * store with transactions a migration lands whole or not at all. A draft
 * started from a published copy the migration changed is then pointed at the
 * new published revision in a second write, so publishing it is not taken
 * for a conflict.
 */
export async function runMigrations(
  target: MigrationTarget,
  migrations: readonly Migration[],
  options: MigrateOptions = {},
): Promise<MigrateReport> {
  const { schema, store } = target
  checkNames(migrations)
  for (const migration of migrations)
    for (const type of migration.types)
      if (!Object.hasOwn(schema.types, type))
        throw new VandraError(
          'invalid_schema',
          `Migration "${migration.name}": the type "${type}" is not in the schema.`,
        )

  const dryRun = options.dryRun === true
  const actor = options.actor ?? MIGRATION_ACTOR
  const now = () => toDatetime(options.now ? options.now() : Date.now())
  const perspectives: Perspective[] = store.capabilities.drafts ? ['published', 'draft'] : ['published']
  const records = await recordsOf(store, migrations)
  // In a dry run, what the earlier migrations would have left, so the later ones see it.
  const overlay = new Map<string, StoredDocument>()
  const keyOf = (id: string, perspective: Perspective) => `${perspective}:${id}`

  const outcomes: MigrationOutcome[] = []
  let blocked = false
  for (const migration of migrations) {
    const outcome: MigrationOutcome = {
      name: migration.name,
      status: 'done',
      changes: [],
      problems: [],
      warnings: [],
    }
    outcomes.push(outcome)
    const record = records.get(migration.name)
    if (record) {
      outcome.record = record
      continue
    }
    if (blocked) {
      outcome.status = 'blocked'
      continue
    }

    const time = now()
    // Each changed copy is checked against the store as the migration would leave it, so two
    // copies given one unique value clash, and two that swap their values do not.
    const pending: Array<{ perspective: Perspective; before: StoredDocument; after: StoredDocument }> = []
    const left: StoredDocument[] = []
    for (const perspective of perspectives)
      for (const type of migration.types)
        for await (const stored of store.list(type, { perspective })) {
          const before = overlay.get(keyOf(stored._id, perspective)) ?? stored
          const keep = () => {
            if (perspective === 'published') left.push(before)
          }
          let returned: Record<string, unknown> | undefined
          try {
            returned = await migration.up(structuredClone(before), { perspective, schema })
          } catch (error) {
            outcome.problems.push({
              id: before._id,
              perspective,
              message: `up threw: ${error instanceof Error ? error.message : String(error)}`,
            })
            keep()
            continue
          }
          if (returned === undefined) {
            keep()
            continue
          }
          if (typeof returned !== 'object' || returned === null || Array.isArray(returned)) {
            outcome.problems.push({
              id: before._id,
              perspective,
              message: 'up must return the document as an object, or undefined to leave it as it is.',
            })
            keep()
            continue
          }
          const next = normalise(before, returned)
          if (sameValue(next, before)) {
            keep()
            continue
          }
          const after = { ...next, _updatedAt: time, _updatedBy: actor.id }
          if (perspective === 'published') left.push(after)
          pending.push({ perspective, before, after })
        }
    const lookups = indexedLookups(store, left)
    for (const { perspective, before, after } of pending) {
      const result = await validateDocument(schema, after, { level: 'complete', lookups })
      const issues =
        perspective === 'published'
          ? result.issues
          : result.issues.filter((issue) => issue.level === 'structural')
      if (issues.length)
        outcome.problems.push({
          id: after._id,
          perspective,
          message:
            perspective === 'published'
              ? 'The published copy would not pass complete validation.'
              : 'The draft would not pass structural validation.',
          issues,
        })
      else outcome.changes.push({ id: after._id, type: after._type, perspective, before, after })
    }

    if (outcome.problems.length) {
      outcome.status = 'failed'
      outcome.changes = []
      blocked = true
      continue
    }

    const newRecord: MigrationRecord = {
      name: migration.name,
      appliedAt: time,
      appliedBy: actor.id,
      changed: outcome.changes.length,
    }
    if (dryRun) {
      outcome.status = 'would-apply'
      outcome.record = newRecord
      for (const change of outcome.changes) overlay.set(keyOf(change.id, change.perspective), change.after)
      continue
    }

    const mutations: Mutation[] = outcome.changes.map((change) => ({
      op: 'replace',
      doc: change.after,
      perspective: change.perspective,
      ifRev: change.before._rev,
    }))
    mutations.push({
      op: 'create',
      perspective: 'published',
      doc: {
        _id: migrationRecordId(migration.name),
        _type: MIGRATION_TYPE,
        _rev: '',
        _createdAt: time,
        _updatedAt: time,
        _updatedBy: actor.id,
        ...newRecord,
        ...(migration.description ? { description: migration.description } : {}),
      },
    })
    const written = await store.write(mutations, { actor: actor.id, operation: `migrate:${migration.name}` })
    target.engine?.invalidate(outcome.changes.map((change) => change.id))
    if (!written.ok) {
      const failed = written.results.find((entry) => !entry.ok)
      const partly = !store.capabilities.transactions && written.results.some((entry) => entry.ok)
      throw new VandraError(
        failed && !failed.ok && failed.code === 'conflict' ? 'conflict' : 'internal',
        `Migration "${migration.name}" could not be written: ${failed && !failed.ok ? failed.message : 'the store refused the write'}.${
          partly
            ? ' The store has no transactions, so the copies before that one were changed and the migration is not recorded. Fix the cause and check those documents before running it again.'
            : ' Nothing was changed.'
        }`,
        { details: { migration: migration.name, id: failed?.id } },
      )
    }
    const revs = new Map<string, string>()
    written.results.forEach((entry, at) => {
      if (entry.ok && entry.rev !== undefined)
        revs.set(keyOf(entry.id, mutations[at]!.perspective), entry.rev)
    })
    outcome.status = 'applied'
    outcome.record = newRecord

    // Point drafts started from a changed published copy at its new revision.
    if (store.capabilities.drafts) {
      const republished = outcome.changes.filter((change) => change.perspective === 'published')
      if (republished.length) {
        const drafts = await store.get(
          republished.map((change) => change.id),
          { perspective: 'draft' },
        )
        const fixes: Mutation[] = []
        drafts.forEach((draft, at) => {
          const change = republished[at]!
          const newRev = revs.get(keyOf(change.id, 'published'))
          if (!draft || newRev === undefined || draft._baseRev !== change.before._rev) return
          fixes.push({
            op: 'replace',
            perspective: 'draft',
            doc: { ...draft, _baseRev: newRev },
            ifRev: draft._rev,
          })
        })
        if (fixes.length) {
          const fixed = await store.write(fixes, { actor: actor.id, operation: `migrate:${migration.name}` })
          target.engine?.invalidate(fixes.map((fix) => (fix.op === 'delete' ? fix.id : fix.doc._id)))
          if (!fixed.ok)
            outcome.warnings.push(
              'Some drafts still point at the published revision from before the migration, so publishing them will ask to confirm the overwrite.',
            )
        }
      }
    }
  }

  return { ok: !outcomes.some((o) => o.status === 'failed'), dryRun, migrations: outcomes }
}
