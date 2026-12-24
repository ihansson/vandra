import {
  type AnySchema,
  type DocumentStore,
  type HistoryEntry,
  type Mutation,
  type MutationResult,
  type PatchStep,
  type Perspective,
  type Query,
  type ReadOptions,
  type SearchOptions,
  type SearchResult,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
  type StoreQueryResult,
  Unsupported,
  VandraError,
  type WriteOptions,
  type WriteResult,
} from '@vandracms/core'
import { type Dialect, dialectOf, pgQuery, type TableNames } from './dialect.js'
import type { Row, SqlDriver, SqlExecutor } from './driver.js'
import { searchTokens, translate, translateAggregate, Untranslatable, visible } from './query.js'
import { join, list, raw, type Sql, sql } from './sql.js'

/**
 * The most parameters a query is sent with. SQLite takes 32,766 in one
 * statement and Postgres 65,535. A query with longer lists goes back to core.
 */
const MAX_QUERY_PARAMS = 30_000

/** The part of a field definition the uniqueness guard reads. */
interface FieldDef {
  unique?: { scope?: readonly string[] } | undefined
}

/** The JSON type to compare a scalar as, or nothing for any other value. */
function baseOf(value: unknown): 'str' | 'num' | 'bool' | undefined {
  if (typeof value === 'string') return 'str'
  if (typeof value === 'number' && Number.isFinite(value)) return 'num'
  if (typeof value === 'boolean') return 'bool'
  return undefined
}

/** A scalar as the typed expressions give it back: booleans as 1 and 0. */
function scalarOf(value: unknown): string | number {
  return typeof value === 'boolean' ? (value ? 1 : 0) : (value as string | number)
}

export interface SqlStoreOptions {
  /** The store's `name`. */
  name: string
  /** A driver, or a function that opens one on first use. */
  driver: SqlDriver | (() => Promise<SqlDriver>)
  /** Put in front of every table name. Letters, digits and underscores. Default `vandra_`. */
  tablePrefix?: string
  /** Create the tables on first use. Default true. With false they must exist already. */
  createTables?: boolean
  /** Keep a full-text index and declare `search`. Default true. */
  search?: boolean
  /** Declared as `concurrentWriters`. */
  concurrentWriters: boolean
  /** The schema, for a store used without core, which otherwise passes it through `bind`. */
  schema?: AnySchema
  /** How much history is kept. See `SqlHistoryOptions`. */
  history?: SqlHistoryOptions
}

/**
 * How much of each document's history is kept (spec section 09). The rule is
 * the file store's: the newest revisions whole, then one an hour for a while.
 */
export interface SqlHistoryOptions {
  /** How many of the newest revisions of each document are always kept. Default 100. */
  keep?: number
  /**
   * How many days older revisions are kept for, thinned to the last one of
   * each hour. Also how long the history of a deleted document is kept, and
   * so how long it can be restored. Default 30.
   */
  days?: number
  /**
   * False keeps every revision for ever, those of deleted documents included,
   * and the table then grows with every write. Default true.
   */
  thin?: boolean
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** A document's history is thinned each time it has grown to a multiple of this many revisions. */
const THIN_EVERY = 32
/** The row of the meta table that says when the history of deleted documents was last cleared. */
const SWEPT = 'swept'

/**
 * Which history rows to keep, given them oldest first: the newest `keep`, and
 * of the older ones the last of each hour for `days` days.
 */
export function retainHistory<T extends { time: string }>(
  rows: readonly T[],
  keep: number,
  days: number,
  now = Date.now(),
): T[] {
  const recentFrom = Math.max(0, rows.length - keep)
  return rows.filter((row, index) => {
    if (index >= recentFrom) return true
    const time = Date.parse(row.time)
    if (Number.isNaN(time) || now - time > days * DAY_MS) return false
    const next = Date.parse(rows[index + 1]!.time)
    return Math.floor(time / HOUR_MS) !== Math.floor(next / HOUR_MS)
  })
}

/** What the SQL stores add to the store interface. */
export interface SqlStore extends DocumentStore {
  /** Create the tables now instead of on first use. */
  ready(): Promise<void>
  referencing(id: string, opts?: ReadOptions): Promise<StoredDocument[]>
  close(): Promise<void>
}

/** The layout of the tables. A store refuses a database written by a newer layout. */
const LAYOUT = 1
const CHUNK = 500
/** Postgres refuses a text search value over about a megabyte. */
const SEARCH_TEXT_LIMIT = 200_000

function newRev(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

type Obj = Record<string, unknown>

/** Every reference anywhere inside a document, with where it is. Needs no schema. */
function collectRefs(value: unknown, path: string, out: Array<{ path: string; to: string }>): void {
  if (Array.isArray(value)) {
    for (const [at, item] of value.entries()) collectRefs(item, path ? `${path}.${at}` : String(at), out)
  } else if (typeof value === 'object' && value !== null) {
    const record = value as Obj
    if (typeof record._ref === 'string') out.push({ path, to: record._ref })
    for (const [key, item] of Object.entries(record))
      if (typeof item === 'object') collectRefs(item, path ? `${path}.${key}` : key, out)
  }
}

/** Every string in a document's own fields, which is what search looks through. */
function textOf(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) textOf(item, out)
  else if (typeof value === 'object' && value !== null)
    for (const [key, item] of Object.entries(value)) if (!key.startsWith('_')) textOf(item, out)
}

function parse<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

function toDoc(row: Row): StoredDocument {
  return { ...parse<StoredDocument>(row.doc), _rev: String(row.rev) }
}

/** Thrown inside a write transaction to roll it back and report the results so far. */
class Abandon extends Error {
  constructor(readonly results: MutationResult[]) {
    super('The write was rolled back.')
  }
}

export function createSqlStore(options: SqlStoreOptions): SqlStore {
  const prefix = options.tablePrefix ?? 'vandra_'
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(prefix))
    throw new VandraError(
      'invalid_schema',
      `"${prefix}" is not a usable table prefix. Use letters, digits and underscores.`,
    )
  const names: TableNames = {
    documents: `${prefix}documents`,
    refs: `${prefix}refs`,
    history: `${prefix}history`,
    meta: `${prefix}meta`,
    search: `${prefix}search`,
  }
  const searching = options.search !== false
  const capabilities: StoreCapabilities = Object.freeze({
    query: true,
    transactions: true,
    drafts: true,
    history: true,
    search: searching,
    watch: false,
    version: true,
    concurrentWriters: options.concurrentWriters,
    aggregate: true,
  })
  const T = {
    documents: raw(names.documents),
    refs: raw(names.refs),
    history: raw(names.history),
    meta: raw(names.meta),
    search: raw(names.search),
  }
  let schema = options.schema
  const thinning = options.history?.thin !== false
  const keepNewest = Math.max(1, Math.floor(options.history?.keep ?? 100))
  const keepDays = Math.max(0, options.history?.days ?? 30)
  /** When this process next asks whether the history of deleted documents is due a sweep. */
  let sweepFrom = 0

  let opening: Promise<{ driver: SqlDriver; d: Dialect }> | undefined
  let closed = false

  async function open(): Promise<{ driver: SqlDriver; d: Dialect }> {
    const driver = typeof options.driver === 'function' ? await options.driver() : options.driver
    const d = dialectOf(driver.dialect)
    try {
      if (options.createTables !== false)
        await driver.transaction(async (tx) => {
          // Two servers starting at once must not both create the tables.
          if (d.name === 'postgres') await tx.all('SELECT pg_advisory_xact_lock(7262011)', [])
          for (const statement of d.ddl(names, searching)) await tx.run(statement, [])
          for (const [key, value] of [
            ['layout', String(LAYOUT)],
            ['version', '0'],
          ])
            await tx.run(
              `INSERT INTO ${names.meta} (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`,
              [key, value],
            )
        })
      const [row] = await driver.all(`SELECT value FROM ${names.meta} WHERE key = 'layout'`, [])
      if (Number(row?.value) > LAYOUT)
        throw new VandraError(
          'internal',
          `The tables were written by a newer version of this store (layout ${String(row?.value)}, this one knows ${LAYOUT}). Upgrade the store package.`,
        )
    } catch (error) {
      await driver.close().catch(() => {})
      throw error
    }
    return { driver, d }
  }

  function db(): Promise<{ driver: SqlDriver; d: Dialect }> {
    if (closed) throw new VandraError('internal', `The ${options.name} store is closed.`)
    if (!opening) {
      opening = open()
      // A failed start is tried again on the next call.
      opening.catch(() => {
        opening = undefined
      })
    }
    return opening
  }

  const all = (on: SqlExecutor, statement: Sql) => on.all(statement.text, statement.params)
  const run = (on: SqlExecutor, statement: Sql) => on.run(statement.text, statement.params)
  const perspectiveOf = (value: Perspective | undefined): Perspective => {
    const wanted = value ?? 'published'
    if (wanted !== 'published' && wanted !== 'draft')
      throw new VandraError('validation', `"${String(wanted)}" is not a perspective.`)
    return wanted
  }

  /**
   * Core checks `.unique()` before it writes, which leaves a gap: two servers
   * on one database can each find a value free and both publish it. Once every
   * mutation of a write is applied, and before it commits, each unique value of
   * the published copies it wrote is looked up among the other published
   * copies. Checking at the end, not after each mutation, lets one write move a
   * value from one document to another. The values of one field are looked up
   * together, so a write of many documents reads the table once per unique
   * field and not once per document. On Postgres a lock is held on each value,
   * taken in a fixed order so two writes cannot deadlock (SQLite's write
   * transaction already holds the whole database). Returns the index of the
   * mutation that clashes and the message, or nothing. Only scalar values and
   * scopes are checked here; core's own check covers the rest.
   */
  async function uniqueClash(
    tx: SqlExecutor,
    d: Dialect,
    mutations: readonly Mutation[],
  ): Promise<{ index: number; message: string } | undefined> {
    if (!schema) return
    // The last write to each published copy is the one that stays.
    const last = new Map<string, number>()
    mutations.forEach((mutation, index) => {
      const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
      if (perspectiveOf(mutation.perspective) === 'published') last.set(id, index)
    })
    type Check = {
      index: number
      doc: StoredDocument
      field: string
      isRef: boolean
      value: string | number | boolean
      scope: Array<{ name: string; value: unknown }>
      lock: string
    }
    /** The value a unique field holds, as it is compared: a reference by the id it points to. */
    const held = (doc: Obj, field: string): { value: unknown; isRef: boolean } => {
      const found = doc[field]
      const isRef =
        typeof found === 'object' && found !== null && typeof (found as { _ref?: unknown })._ref === 'string'
      return { value: isRef ? (found as { _ref: string })._ref : found, isRef }
    }
    const checks: Check[] = []
    for (const index of last.values()) {
      const mutation = mutations[index]!
      if (mutation.op === 'delete') continue
      const doc = mutation.doc
      const type = schema.types[doc._type]
      if (!type) continue
      for (const [field, definition] of Object.entries(type.fields as Record<string, { def: FieldDef }>)) {
        const unique = definition.def.unique
        if (!unique) continue
        const { value, isRef } = held(doc, field)
        if (!baseOf(value)) continue
        const scope: Array<{ name: string; value: unknown }> = (unique.scope ?? []).map((name) => ({
          name,
          value: doc[name],
        }))
        if (type.localized && !unique.scope) scope.push({ name: '_locale', value: doc._locale })
        // A scope value that is not a scalar is left to core's check.
        if (!scope.every((part) => part.value === undefined || baseOf(part.value))) continue
        checks.push({
          index,
          doc,
          field,
          isRef,
          value: value as string | number | boolean,
          scope,
          lock: JSON.stringify([doc._type, field, value, ...scope.map((part) => part.value ?? null)]),
        })
      }
    }
    if (checks.length === 0) return
    if (d.name === 'postgres') {
      const locks = [...new Set(checks.map((check) => check.lock))].sort()
      // One statement for many locks. The numbered rows keep the order the same for every writer.
      for (let start = 0; start < locks.length; start += CHUNK) {
        const rows = locks
          .slice(start, start + CHUNK)
          .map((lock, n) => sql`(${raw(String(n))}, ${lock}::text)`)
        await all(
          tx,
          sql`SELECT pg_advisory_xact_lock(7262012, hashtext(l.v)) FROM (SELECT v FROM (VALUES ${join(rows, ', ')}) AS t(n, v) ORDER BY n) l`,
        )
      }
    }

    // Every published copy that holds one of the values, read once for each type, field and kind of value.
    type Holder = { id: string; doc: Obj }
    const holders = new Map<string, Map<string, Holder[]>>()
    const groupOf = (check: Check) =>
      JSON.stringify([check.doc._type, check.field, check.isRef, baseOf(check.value)])
    const keyOf = (value: unknown) => `${typeof value}:${String(value)}`
    const groups = new Map<string, Check[]>()
    for (const check of checks) {
      const group = groups.get(groupOf(check))
      if (group) group.push(check)
      else groups.set(groupOf(check), [check])
    }
    for (const [name, group] of groups) {
      const first = group[0]!
      const base = baseOf(first.value)!
      const expr = d.typed({ path: first.isRef ? [first.field, '_ref'] : [first.field] }, base)
      const values = [...new Set(group.map((check) => scalarOf(check.value)))]
      const found = new Map<string, Holder[]>()
      for (let start = 0; start < values.length; start += CHUNK) {
        const rows = await all(
          tx,
          sql`SELECT d.id, d.doc FROM ${T.documents} d WHERE d.perspective = 'published' AND d.type = ${first.doc._type} AND ${expr} IN (${list(
            values.slice(start, start + CHUNK),
          )})`,
        )
        for (const row of rows) {
          const doc = parse<Obj>(row.doc)
          const key = keyOf(held(doc, first.field).value)
          const list = found.get(key)
          if (list) list.push({ id: String(row.id), doc })
          else found.set(key, [{ id: String(row.id), doc }])
        }
      }
      holders.set(name, found)
    }
    /** Whether a stored copy is in the scope the check names: the same scalar, or the field absent in both. */
    const inScope = (holder: Obj, scope: Check['scope']) =>
      scope.every(({ name, value }) => {
        const other = holder[name]
        // The locale column holds NULL for a missing locale and for null alike.
        if (value === undefined) return name === '_locale' ? other == null : other === undefined
        return typeof other === typeof value && other === value
      })
    // From the last mutation back, so of two copies written together the later is the one refused.
    for (const check of checks.sort((a, b) => b.index - a.index)) {
      const taken = holders
        .get(groupOf(check))
        ?.get(keyOf(check.value))
        ?.find((holder) => holder.id !== check.doc._id && inScope(holder.doc, check.scope))
      if (taken) {
        const within = check.scope.length
          ? ` with the same ${check.scope.map((part) => part.name).join(', ')}`
          : ''
        return {
          index: check.index,
          message: `The published ${check.doc._type} "${taken.id}"${within} already has this value at ${check.field}, which must be unique. Run \`vandra check\` to list every value held twice.`,
        }
      }
    }
    return
  }

  /** Write one mutation inside the transaction. */
  async function apply(
    tx: SqlExecutor,
    d: Dialect,
    mutation: Mutation,
    opts: WriteOptions,
  ): Promise<MutationResult> {
    const perspective = perspectiveOf(mutation.perspective)
    const id = mutation.op === 'delete' ? mutation.id : mutation.doc._id
    const [current] = await all(
      tx,
      sql`SELECT rev FROM ${T.documents} WHERE id = ${id} AND perspective = ${perspective}${raw(d.forUpdate)}`,
    )
    const fail = (code: 'already_exists' | 'not_found' | 'conflict', message: string): MutationResult => ({
      ok: false,
      id,
      perspective,
      code,
      message,
      ...(current && code === 'conflict' ? { currentRev: String(current.rev) } : {}),
    })
    const exists = () => fail('already_exists', `A ${perspective} copy of "${id}" already exists.`)

    if (mutation.op === 'create') {
      if (current) return exists()
    } else {
      if (!current) return fail('not_found', `There is no ${perspective} copy of "${id}".`)
      if (mutation.ifRev !== undefined && mutation.ifRev !== current.rev)
        return fail(
          'conflict',
          `"${id}" has changed: expected revision ${mutation.ifRev}, found ${String(current.rev)}.`,
        )
    }

    const record = async (rev: string, doc: string | null) => {
      if (opts.history === false) return
      const patch = opts.patches?.[id]
      await run(
        tx,
        sql`INSERT INTO ${T.history} (id, perspective, rev, actor, time, operation, patch, doc) VALUES (${id}, ${perspective}, ${rev}, ${
          opts.actor ?? (mutation.op === 'delete' ? 'system' : mutation.doc._updatedBy)
        }, ${new Date().toISOString()}, ${opts.operation ?? `store.${mutation.op}`}, ${
          patch ? sql`${JSON.stringify(patch)}${raw(d.name === 'postgres' ? '::jsonb' : '')}` : raw('NULL')
        }, ${doc === null ? raw('NULL') : sql`${doc}${raw(d.name === 'postgres' ? '::jsonb' : '')}`})`,
      )
      await thin()
    }
    /** Drop the revisions of this document that the retention rule no longer keeps. */
    const thin = async () => {
      if (!thinning) return
      // Counted in the table and not in memory: a process may live for a single write.
      const [counted] = await all(tx, sql`SELECT count(*) AS n FROM ${T.history} WHERE id = ${id}`)
      const count = Number(counted?.n ?? 0)
      if (count <= keepNewest || count % THIN_EVERY !== 0) return
      const rows = (await all(tx, sql`SELECT seq, time FROM ${T.history} WHERE id = ${id} ORDER BY seq`)).map(
        (row) => ({ seq: row.seq, time: String(row.time) }),
      )
      const kept = new Set(retainHistory(rows, keepNewest, keepDays).map((row) => row.seq))
      const dropped = rows.filter((row) => !kept.has(row.seq)).map((row) => row.seq)
      for (let start = 0; start < dropped.length; start += CHUNK)
        await run(
          tx,
          sql`DELETE FROM ${T.history} WHERE id = ${id} AND seq IN (${list(dropped.slice(start, start + CHUNK))})`,
        )
    }
    const unindex = async () => {
      await run(tx, sql`DELETE FROM ${T.refs} WHERE from_id = ${id} AND from_perspective = ${perspective}`)
    }

    if (mutation.op === 'delete') {
      if (searching && d.name === 'sqlite')
        await run(
          tx,
          sql`DELETE FROM ${T.search} WHERE rowid = (SELECT rid FROM ${T.documents} WHERE id = ${id} AND perspective = ${perspective})`,
        )
      await run(tx, sql`DELETE FROM ${T.documents} WHERE id = ${id} AND perspective = ${perspective}`)
      await unindex()
      await record(String(current!.rev), null)
      return { ok: true, id, perspective }
    }

    const rev = newRev()
    const { _rev: _dropped, ...content } = mutation.doc
    const json = JSON.stringify(content)
    const strings: string[] = []
    if (searching) textOf(content, strings)
    const text = strings.join('\n').slice(0, SEARCH_TEXT_LIMIT)
    const columns = {
      type: mutation.doc._type,
      locale: mutation.doc._locale ?? null,
      translation_key: mutation.doc._translationKey ?? null,
      created_at: mutation.doc._createdAt ?? null,
      updated_at: mutation.doc._updatedAt ?? null,
    }
    const tsvector = searching && d.name === 'postgres'
    if (mutation.op === 'create') {
      const inserted = await run(
        tx,
        sql`INSERT INTO ${T.documents} (id, perspective, type, locale, translation_key, rev, doc, created_at, updated_at${raw(
          tsvector ? ', search' : '',
        )}) VALUES (${id}, ${perspective}, ${columns.type}, ${columns.locale}, ${columns.translation_key}, ${rev}, ${json}${raw(
          d.name === 'postgres' ? '::jsonb' : '',
        )}, ${columns.created_at}, ${columns.updated_at}${tsvector ? sql`, to_tsvector('simple', ${text})` : raw('')}) ON CONFLICT (id, perspective) DO NOTHING`,
      )
      // Another writer created it between the check and the insert.
      if (inserted === 0) return exists()
    } else {
      await run(
        tx,
        sql`UPDATE ${T.documents} SET type = ${columns.type}, locale = ${columns.locale}, translation_key = ${columns.translation_key}, rev = ${rev}, doc = ${json}${raw(
          d.name === 'postgres' ? '::jsonb' : '',
        )}, created_at = ${columns.created_at}, updated_at = ${columns.updated_at}${
          tsvector ? sql`, search = to_tsvector('simple', ${text})` : raw('')
        } WHERE id = ${id} AND perspective = ${perspective}`,
      )
      await unindex()
    }
    if (searching && d.name === 'sqlite') {
      const [row] = await all(
        tx,
        sql`SELECT rid FROM ${T.documents} WHERE id = ${id} AND perspective = ${perspective}`,
      )
      if (mutation.op === 'replace') await run(tx, sql`DELETE FROM ${T.search} WHERE rowid = ${row!.rid}`)
      await run(tx, sql`INSERT INTO ${T.search} (rowid, body) VALUES (${row!.rid}, ${text})`)
    }
    const refs: Array<{ path: string; to: string }> = []
    collectRefs(content, '', refs)
    for (let start = 0; start < refs.length; start += 100) {
      const batch = refs.slice(start, start + 100)
      await tx.run(
        `INSERT INTO ${names.refs} (from_id, from_perspective, path, to_id) VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')}`,
        batch.flatMap((ref) => [id, perspective, ref.path, ref.to]),
      )
    }
    await record(rev, JSON.stringify({ ...content, _rev: rev }))
    return { ok: true, id, perspective, rev }
  }

  /**
   * Once a day across every process on the database, drop the history of
   * documents that are gone and were last written more than `days` days ago.
   * Until then a deleted document can be restored. A sweep that fails is
   * rolled back with its claim, and never fails the write it follows.
   */
  async function sweep(driver: SqlDriver): Promise<void> {
    const now = Date.now()
    if (!thinning || now < sweepFrom) return
    sweepFrom = now + HOUR_MS
    const before = (ms: number) => new Date(now - ms).toISOString()
    try {
      await driver.transaction(async (tx) => {
        const claimed = await run(
          tx,
          sql`INSERT INTO ${T.meta} (key, value) VALUES (${SWEPT}, ${before(0)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE ${T.meta}.value < ${before(DAY_MS)}`,
        )
        if (claimed === 0) return
        await run(
          tx,
          sql`DELETE FROM ${T.history} WHERE id IN (SELECT h.id FROM ${T.history} h WHERE NOT EXISTS (SELECT 1 FROM ${T.documents} d WHERE d.id = h.id) GROUP BY h.id HAVING MAX(h.time) < ${before(keepDays * DAY_MS)})`,
        )
      })
    } catch {
      // Tried again within the hour.
    }
  }

  const store: SqlStore = {
    name: options.name,
    apiVersion: STORE_API_VERSION,
    capabilities,

    async ready() {
      await db()
    },

    bind(context) {
      schema = context.schema
    },

    async get(ids: string[], opts?: ReadOptions) {
      const perspective = perspectiveOf(opts?.perspective)
      const { driver } = await db()
      const found = new Map<string, StoredDocument>()
      const wanted = [...new Set(ids)]
      for (let start = 0; start < wanted.length; start += CHUNK) {
        const rows = await all(
          driver,
          sql`SELECT id, rev, doc FROM ${T.documents} WHERE perspective = ${perspective} AND id IN (${list(
            wanted.slice(start, start + CHUNK),
          )})`,
        )
        for (const row of rows) found.set(String(row.id), toDoc(row))
      }
      // Each caller gets its own copy, as from any store.
      return ids.map((id) => {
        const doc = found.get(id)
        return doc ? structuredClone(doc) : null
      })
    },

    async *list(type: string | null, opts?: ReadOptions) {
      const perspective = perspectiveOf(opts?.perspective)
      const { driver } = await db()
      // Read in pages by id, so a long list holds no cursor open and a write in between does no harm.
      let after: string | undefined
      for (;;) {
        const rows = await all(
          driver,
          sql`SELECT id, rev, doc FROM ${T.documents} WHERE perspective = ${perspective}${
            type === null ? raw('') : sql` AND type = ${type}`
          }${after === undefined ? raw('') : sql` AND id > ${after}`} ORDER BY id LIMIT ${raw(String(CHUNK))}`,
        )
        for (const row of rows) yield toDoc(row)
        if (rows.length < CHUNK) return
        after = String(rows.at(-1)!.id)
      }
    },

    async write(mutations: Mutation[], opts: WriteOptions = {}): Promise<WriteResult> {
      for (const mutation of mutations) perspectiveOf(mutation.perspective)
      const { driver, d } = await db()
      try {
        const results = await driver.transaction(async (tx) => {
          const done: MutationResult[] = []
          for (const mutation of mutations) {
            const result = await apply(tx, d, mutation, opts)
            done.push(result)
            if (!result.ok) throw new Abandon(done)
          }
          const clash = await uniqueClash(tx, d, mutations)
          if (clash) {
            const failed = done[clash.index]!
            done[clash.index] = {
              ok: false,
              id: failed.id,
              perspective: failed.perspective,
              code: 'conflict',
              message: clash.message,
            }
            // As for any refused mutation, the results end at the one refused.
            throw new Abandon(done.slice(0, clash.index + 1))
          }
          if (done.length > 0)
            await run(
              tx,
              sql`UPDATE ${T.meta} SET value = ${d.cast(sql`${d.cast(raw('value'), 'integer')} + 1`, 'text')} WHERE key = 'version'`,
            )
          return done
        })
        await sweep(driver)
        return { ok: true, results }
      } catch (error) {
        if (error instanceof Abandon) return { ok: false, results: error.results }
        throw error
      }
    },

    async query(q: Query): Promise<StoreQueryResult | Unsupported> {
      const { driver, d } = await db()
      if (q.aggregate !== undefined) {
        let aggregate: ReturnType<typeof translateAggregate>
        try {
          aggregate = translateAggregate(d, names, schema, q, { search: searching })
        } catch (error) {
          if (error instanceof Untranslatable) return Unsupported
          throw error
        }
        if (aggregate.rows.params.length > MAX_QUERY_PARAMS) return Unsupported
        const rows = await all(driver, aggregate.rows)
        const result: StoreQueryResult = {
          documents: [],
          groups: rows.slice(0, aggregate.limit).map(aggregate.read),
        }
        if (rows.length > aggregate.limit) result.cursor = aggregate.cursorAfter()
        return result
      }
      let translated: ReturnType<typeof translate>
      try {
        translated = translate(d, names, schema, q, { search: searching })
      } catch (error) {
        if (error instanceof Untranslatable) return Unsupported
        throw error
      }
      if (translated.rows.params.length > MAX_QUERY_PARAMS) return Unsupported
      const result: StoreQueryResult = { documents: (await all(driver, translated.rows)).map(toDoc) }
      const { limit } = translated
      if (limit !== undefined && result.documents.length > limit) {
        result.documents.length = limit
        const last = result.documents.at(-1)
        if (last) result.cursor = translated.cursorAfter(last)
      }
      if (translated.count) result.count = Number((await all(driver, translated.count))[0]?.n ?? 0)
      return result
    },

    async *history(id: string): AsyncIterable<HistoryEntry> {
      const { driver } = await db()
      let before: unknown
      for (;;) {
        const rows = await all(
          driver,
          sql`SELECT seq, rev, actor, time, operation, patch, doc FROM ${T.history} WHERE id = ${id}${
            before === undefined ? raw('') : sql` AND seq < ${before}`
          } ORDER BY seq DESC LIMIT 100`,
        )
        for (const row of rows) {
          const entry: HistoryEntry = {
            id,
            rev: String(row.rev),
            actor: String(row.actor),
            time: String(row.time),
            operation: String(row.operation),
          }
          if (row.patch !== null && row.patch !== undefined) entry.patch = parse<PatchStep[]>(row.patch)
          if (row.doc !== null && row.doc !== undefined) entry.doc = parse<StoredDocument>(row.doc)
          yield entry
        }
        if (rows.length < 100) return
        before = rows.at(-1)!.seq
      }
    },

    async version() {
      const { driver } = await db()
      const [row] = await driver.all(`SELECT value FROM ${names.meta} WHERE key = 'version'`, [])
      return String(row?.value ?? '0')
    },

    async referencing(id: string, opts?: ReadOptions) {
      const perspective = perspectiveOf(opts?.perspective)
      const { driver } = await db()
      const rows = await all(
        driver,
        sql`SELECT d.id, d.rev, d.doc FROM ${T.documents} d WHERE d.perspective = ${perspective} AND EXISTS (SELECT 1 FROM ${T.refs} r WHERE r.to_id = ${id} AND r.from_perspective = ${perspective} AND r.from_id = d.id) ORDER BY d.id`,
      )
      return rows.map(toDoc)
    },

    async close() {
      if (closed) return
      closed = true
      const opened = await opening?.catch(() => undefined)
      await opened?.driver.close()
    },
  }

  if (searching)
    store.search = async (term: string, opts: SearchOptions): Promise<SearchResult> => {
      const { driver, d } = await db()
      const tokens = searchTokens(term)
      if (tokens.length === 0) return { hits: [] }
      const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? 50)), 1000)
      const offset = /^\d+$/.test(opts.cursor ?? '') ? Number(opts.cursor) : 0
      const filters: Sql[] = []
      if (opts.types) filters.push(opts.types.length > 0 ? sql`d.type IN (${list(opts.types)})` : d.FALSE)
      if (opts.locale !== undefined) filters.push(sql`(d.locale IS NULL OR d.locale = ${opts.locale})`)
      const rest = join(
        filters.map((filter) => sql` AND ${filter}`),
        '',
      )
      const paging = raw(` LIMIT ${limit + 1} OFFSET ${offset}`)
      const base = sql`WITH v AS (${visible(names, perspectiveOf(opts.perspective))})`
      const rows =
        d.name === 'sqlite'
          ? await all(
              driver,
              sql`${base} SELECT d.id, -s.rank AS score FROM (SELECT rowid AS rid, rank FROM ${T.search} WHERE ${T.search} MATCH ${tokens
                .map((token) => `"${token}"*`)
                .join(' ')}) s JOIN v d ON d.rid = s.rid WHERE 1 = 1${rest} ORDER BY s.rank, d.id${paging}`,
            )
          : await all(
              driver,
              sql`${base} SELECT d.id, ts_rank(d.search, to_tsquery('simple', ${pgQuery(tokens)})) AS score FROM v d WHERE d.search @@ to_tsquery('simple', ${pgQuery(
                tokens,
              )})${rest} ORDER BY score DESC, d.id${paging}`,
            )
      const page = rows.slice(0, limit)
      return {
        hits: page.map((row) => ({ id: String(row.id), score: Number(row.score) })),
        ...(rows.length > limit ? { cursor: String(offset + limit) } : {}),
      }
    }

  return store
}
