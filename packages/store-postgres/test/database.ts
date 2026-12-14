/**
 * The database the tests run against. With `VANDRA_TEST_POSTGRES_URL` set it
 * is a real Postgres, each store in its own set of tables. Without, it is
 * PGlite, which is Postgres compiled to run inside the test process.
 */
import { PGlite } from '@electric-sql/pglite'
import { type PgPool, type PostgresStore, postgresStore } from '../src/index.js'

const url = process.env.VANDRA_TEST_POSTGRES_URL
export const real = url !== undefined && url !== ''

/** PGlite has one connection, so a transaction keeps everything else waiting until it ends. */
function pglitePool(db: PGlite): PgPool {
  let tail: Promise<unknown> = Promise.resolve()
  let held = false
  const query = async (text: string, values?: unknown[]) => {
    const result = await db.query(text, values)
    return { rows: result.rows as any[], rowCount: result.affectedRows ?? 0 }
  }
  return {
    async query(text, values) {
      while (held) await tail
      return query(text, values)
    },
    async connect() {
      let release!: () => void
      const mine = new Promise<void>((resolve) => {
        release = resolve
      })
      const before = tail
      tail = before.then(() => mine)
      await before
      held = true
      return {
        query,
        release() {
          held = false
          release()
        },
      }
    },
  }
}

let shared: Promise<PGlite> | undefined
let count = 0

/** A new, empty store. On PGlite every store shares one database and has its own tables. */
export async function emptyStore(options: { search?: boolean } = {}): Promise<PostgresStore> {
  const tablePrefix = `t${process.pid}_${Date.now().toString(36)}_${++count}_`
  if (real) return postgresStore({ url: url!, tablePrefix, ...options })
  shared ??= PGlite.create()
  return postgresStore({ pool: pglitePool(await shared), tablePrefix, ...options })
}

export async function closeDatabase(): Promise<void> {
  await (await shared)?.close()
  shared = undefined
}
