/**
 * The modes the end-to-end suites run the example project in: A with
 * `vandra dev` on local files, C with `vandra start` on a database, and D,
 * the project's own app with the CMS mounted at /cms. Modes C and D run on
 * SQLite always, and on Postgres too when VANDRA_TEST_POSTGRES_URL names a
 * server (CI sets one).
 */
import path from 'node:path'
import { hashToken, newToken } from '@vandracms/auth-token'
import { freshDatabase, POSTGRES_URL, type Running, startApp, startVandra, vandraOk } from './harness.ts'

/** A `write` API token the hosted modes accept, from VANDRA_ADMIN_TOKEN_HASH. */
export const TOKEN = newToken('admin')
const TOKEN_HASH = await hashToken(TOKEN)

export interface StartOptions {
  env?: Record<string, string>
  beforeLaunch?(env: Record<string, string>): Promise<void>
}

export interface Mode {
  name: string
  /** `local` for mode A, where every request runs as the developer. */
  kind: 'local' | 'hosted'
  /** Where the CMS is mounted below the origin. */
  basePath: string
  /** Mode D's app serves the site itself. */
  site: boolean
  /**
   * Starts the copy in `dir`. `env` is added to the process's environment;
   * `beforeLaunch` runs once the store is ready (seeded, for a database) and
   * before the server starts, with the environment the server will get.
   */
  start(
    dir: string,
    options?: StartOptions,
  ): Promise<{ running: Running; cleanup?: () => Promise<void>; dir: string }>
}

/**
 * Moves the example's content into a database the way spec section 10 says
 * to go from A to C: `vandra export` from the file store, then `vandra import`
 * with the database configured.
 */
async function seed(dir: string, database: string): Promise<void> {
  const archive = path.join(dir, '..', 'archive')
  await vandraOk(dir, ['export', archive])
  await vandraOk(dir, ['import', archive], { DATABASE_URL: database })
}

/** The secret the example's image plugin signs addresses with, in every mode. */
export const IMAGES_SECRET = 'an-e2e-images-secret-of-32-characters-or-more'

const hostedEnv = (database: string) => ({
  VANDRA_IMAGES_SECRET: IMAGES_SECRET,
  DATABASE_URL: database,
  VANDRA_ADMIN_TOKEN_HASH: TOKEN_HASH,
  HOST: '127.0.0.1',
  PORT: '0',
})

/** A database for a hosted mode: an SQLite file in the copy, or a new Postgres database. */
async function database(kind: 'sqlite' | 'postgres') {
  if (kind === 'sqlite') return { url: './data/content.db', drop: async () => {} }
  return freshDatabase(POSTGRES_URL!)
}

const stores: ('sqlite' | 'postgres')[] = POSTGRES_URL ? ['sqlite', 'postgres'] : ['sqlite']

export const MODES: Mode[] = [
  {
    name: 'A: local files, vandra dev',
    kind: 'local',
    basePath: '',
    site: false,
    async start(dir, options = {}) {
      const env = { VANDRA_IMAGES_SECRET: IMAGES_SECRET, ...options.env }
      await options.beforeLaunch?.(env)
      return { dir, running: await startVandra(dir, 'dev', env) }
    },
  },
  ...stores.map(
    (store): Mode => ({
      name: `C: ${store}, vandra start`,
      kind: 'hosted',
      basePath: '',
      site: false,
      async start(dir, options = {}) {
        const db = await database(store)
        await seed(dir, db.url)
        const env = { ...hostedEnv(db.url), ...options.env }
        await options.beforeLaunch?.(env)
        return { dir, running: await startVandra(dir, 'start', env), cleanup: db.drop }
      },
    }),
  ),
  ...stores.map(
    (store): Mode => ({
      name: `D: ${store}, embedded in the app at /cms`,
      kind: 'hosted',
      basePath: '/cms',
      site: true,
      async start(dir, options = {}) {
        const db = await database(store)
        await seed(dir, db.url)
        const env = { ...hostedEnv(db.url), ...options.env }
        await options.beforeLaunch?.(env)
        return { dir, running: await startApp(dir, env), cleanup: db.drop }
      },
    }),
  ),
]
