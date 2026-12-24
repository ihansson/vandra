/**
 * `@vandracms/store-postgres` (spec section 06): documents in Postgres, with
 * queries, drafts, history and search run by the database, and safe to write
 * from several server instances.
 *
 * ```ts
 * import { postgresStore } from '@vandracms/store-postgres'
 * export default defineConfig({ schema, store: postgresStore({ url: process.env.DATABASE_URL! }) })
 * ```
 */
import type { AnySchema } from '@vandracms/core'
import {
  createSqlStore,
  numbered,
  type Row,
  type SqlDriver,
  type SqlExecutor,
  type SqlHistoryOptions,
  type SqlStore,
} from '@vandracms/store-sql'

export interface PgQueryable {
  query(text: string, values?: any[]): Promise<{ rows: any[]; rowCount?: number | null }>
  /** `pg`'s pools and clients raise `error` when a connection is lost, and Node exits when nobody listens. */
  on?(event: 'error', listener: (error: Error) => void): unknown
  off?(event: 'error', listener: (error: Error) => void): unknown
}

/** A connection pool, as `pg`'s `Pool` and the pools of serverless Postgres clients provide it. */
export interface PgPool extends PgQueryable {
  connect(): Promise<PgQueryable & { release(error?: Error | boolean): void }>
  end?(): Promise<void>
}

export interface PostgresStoreOptions {
  /** A connection string. The store opens its own pool with `pg` and closes it. */
  url?: string
  /** A pool to use instead of `url`. The store does not close it. */
  pool?: PgPool
  /** Put in front of every table name. Default `vandra_`. */
  tablePrefix?: string
  /** Create the tables on first use. Default true. With false, create them once with `ready()` from a role that may. */
  createTables?: boolean
  /** Keep a full-text index and declare `search`. Default true. */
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

export type PostgresStore = SqlStore
export type { SqlDriver, SqlHistoryOptions } from '@vandracms/store-sql'

/** Deadlock and serialisation failures, which Postgres asks the client to try again. */
const RETRY = new Set(['40P01', '40001'])

/** A driver over a `pg`-style pool. */
export function poolDriver(pool: PgPool, options: { close?: boolean } = {}): SqlDriver {
  const executor = (on: PgQueryable): SqlExecutor => ({
    async all(text, params) {
      return (await on.query(numbered(text), [...params])).rows as Row[]
    },
    async run(text, params) {
      return (await on.query(numbered(text), [...params])).rowCount ?? 0
    },
  })
  return {
    dialect: 'postgres',
    ...executor(pool),
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      for (let attempt = 1; ; attempt++) {
        const client = await pool.connect()
        let broken: Error | undefined
        // The pool listens only while a client is idle. The query under way, or the next one, fails by itself.
        const lost = (error: Error) => {
          broken = error
        }
        client.on?.('error', lost)
        try {
          await client.query('BEGIN')
          const result = await fn(executor(client))
          await client.query('COMMIT')
          return result
        } catch (error) {
          try {
            await client.query('ROLLBACK')
          } catch (failed) {
            // A connection that cannot roll back is not handed to the next caller.
            broken ??= failed instanceof Error ? failed : new Error(String(failed))
          }
          const code = (error as { code?: unknown } | null)?.code
          if (typeof code !== 'string' || !RETRY.has(code) || attempt >= 4) throw error
        } finally {
          client.off?.('error', lost)
          client.release(broken)
        }
      }
    },
    async close() {
      if (options.close !== false) await pool.end?.()
    },
  }
}

async function openPool(url: string): Promise<SqlDriver> {
  const pg = await import('pg')
  const Pool = pg.default?.Pool ?? pg.Pool
  const pool = new Pool({ connectionString: url })
  // A restart or a failover closes idle connections. The pool has already dropped the one that
  // failed and opens another for the next query, so there is nothing to do but listen.
  pool.on('error', () => {})
  return poolDriver(pool as unknown as PgPool)
}

/**
 * A document store in a Postgres database. Give it a `url`, or a `pool` you
 * already have. Several server instances can write to it at once.
 */
export function postgresStore(options: PostgresStoreOptions): PostgresStore {
  const { url, pool } = options
  if ((url === undefined) === (pool === undefined))
    throw new TypeError('postgresStore needs a `url` or a `pool`, and not both.')
  return createSqlStore({
    name: 'postgres',
    concurrentWriters: true,
    driver: pool ? poolDriver(pool, { close: false }) : () => openPool(url!),
    ...(options.tablePrefix !== undefined ? { tablePrefix: options.tablePrefix } : {}),
    ...(options.createTables !== undefined ? { createTables: options.createTables } : {}),
    ...(options.search !== undefined ? { search: options.search } : {}),
    ...(options.schema !== undefined ? { schema: options.schema } : {}),
    ...(options.history !== undefined ? { history: options.history } : {}),
  })
}
