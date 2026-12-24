/**
 * `@vandracms/store-sqlite` (spec section 06): documents in one SQLite file,
 * with queries, drafts, history and search run by the database.
 *
 * ```ts
 * import { sqliteStore } from '@vandracms/store-sqlite'
 * export default defineConfig({ schema, store: sqliteStore({ path: './data/content.db' }) })
 * ```
 */
import type { AnySchema } from '@vandracms/core'
import {
  createSqlStore,
  type Row,
  type SqlDriver,
  type SqlExecutor,
  type SqlHistoryOptions,
  type SqlStore,
} from '@vandracms/store-sql'

/**
 * A synchronous SQLite database, as `node:sqlite`, `better-sqlite3` and
 * `bun:sqlite` all provide it.
 */
export interface SyncDatabase {
  exec(sql: string): unknown
  prepare(sql: string): {
    all(...params: any[]): unknown[]
    run(...params: any[]): { changes: number | bigint }
  }
  close(): unknown
}

export interface SqliteStoreOptions {
  /** The database file. Its folder is created when missing. `:memory:` keeps everything in the process. */
  path?: string
  /** An open database to use instead of `path`. The store does not close it. */
  database?: SyncDatabase
  /** Put in front of every table name. Default `vandra_`. */
  tablePrefix?: string
  /** Create the tables on first use. Default true. */
  createTables?: boolean
  /** Keep a full-text index (FTS5) and declare `search`. Default true. */
  search?: boolean
  /** Only for use without core, which passes the schema itself. */
  schema?: AnySchema
  /**
   * How much history is kept: the newest `keep` revisions of each document
   * (default 100), then one an hour for `days` days (default 30).
   * `thin: false` keeps every revision.
   */
  history?: SqlHistoryOptions
}

export type SqliteStore = SqlStore
export type { SqlDriver, SqlHistoryOptions } from '@vandracms/store-sql'

const STATEMENTS = 256

/** A driver over a synchronous database. One statement or one transaction runs at a time. */
export function syncDriver(database: SyncDatabase, options: { close?: boolean } = {}): SqlDriver {
  const prepared = new Map<string, ReturnType<SyncDatabase['prepare']>>()
  const statement = (text: string) => {
    let found = prepared.get(text)
    if (!found) {
      if (prepared.size >= STATEMENTS) prepared.clear()
      found = database.prepare(text)
      prepared.set(text, found)
    }
    return found
  }
  const direct: SqlExecutor = {
    async all(text, params) {
      return statement(text).all(...params) as Row[]
    },
    async run(text, params) {
      return Number(statement(text).run(...params).changes)
    },
  }
  // A transaction spans several awaits. Nothing else may run on the connection
  // in between, or it would read changes that are then rolled back.
  let busy = false
  let tail: Promise<unknown> = Promise.resolve()
  const idle = async () => {
    while (busy) await tail
  }
  return {
    dialect: 'sqlite',
    async all(text, params) {
      await idle()
      return direct.all(text, params)
    },
    async run(text, params) {
      await idle()
      return direct.run(text, params)
    },
    transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const work = async (): Promise<T> => {
        busy = true
        try {
          // IMMEDIATE takes the write lock now, so another process waits here and not half way through.
          database.exec('BEGIN IMMEDIATE')
          try {
            const result = await fn(direct)
            database.exec('COMMIT')
            return result
          } catch (error) {
            database.exec('ROLLBACK')
            throw error
          }
        } finally {
          busy = false
        }
      }
      const result = tail.then(work, work)
      tail = result.catch(() => {})
      return result
    },
    async close() {
      await idle()
      prepared.clear()
      if (options.close !== false) database.close()
    },
  }
}

async function openFile(path: string): Promise<SqlDriver> {
  if (path !== ':memory:') {
    const [{ mkdir }, { dirname }] = await Promise.all([import('node:fs/promises'), import('node:path')])
    await mkdir(dirname(path), { recursive: true })
  }
  const { DatabaseSync } = await import('node:sqlite')
  const database = new DatabaseSync(path)
  // WAL lets readers in other processes carry on during a write. A second writer waits for the lock.
  if (path !== ':memory:') database.exec('PRAGMA journal_mode = WAL')
  database.exec('PRAGMA busy_timeout = 5000')
  return syncDriver(database as unknown as SyncDatabase)
}

/**
 * A document store in a SQLite database. Give it a `path`, or an open
 * `database`. It is for one server instance: SQLite's write lock keeps two
 * processes from corrupting each other, but they would queue behind it.
 */
export function sqliteStore(options: SqliteStoreOptions = {}): SqliteStore {
  const { path, database } = options
  if ((path === undefined) === (database === undefined))
    throw new TypeError('sqliteStore needs a `path` or an open `database`, and not both.')
  return createSqlStore({
    name: 'sqlite',
    concurrentWriters: false,
    driver: database ? syncDriver(database, { close: false }) : () => openFile(path!),
    ...(options.tablePrefix !== undefined ? { tablePrefix: options.tablePrefix } : {}),
    ...(options.createTables !== undefined ? { createTables: options.createTables } : {}),
    ...(options.search !== undefined ? { search: options.search } : {}),
    ...(options.schema !== undefined ? { schema: options.schema } : {}),
    ...(options.history !== undefined ? { history: options.history } : {}),
  })
}
