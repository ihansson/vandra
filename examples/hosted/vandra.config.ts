import { fsAssets } from '@vandra/assets-fs'
import { s3Assets } from '@vandra/assets-s3'
import { githubAuth } from '@vandra/auth-github'
import { tokenAuth } from '@vandra/auth-token'
import { fsStore } from '@vandra/store-fs'
import { postgresStore } from '@vandra/store-postgres'
import { sqliteStore } from '@vandra/store-sqlite'
import { defineConfig } from 'vandra'
import { schema } from './schema.ts'

/**
 * One config for every mode. The environment picks where content lives:
 *
 * - No `DATABASE_URL`: local files in content/ (mode A, `vandra dev`).
 * - `DATABASE_URL=postgres://...`: Postgres (mode C or D, several instances).
 * - `DATABASE_URL=./data/content.db`: one SQLite file (mode C or D, one instance).
 *
 * The auth plugins only matter on a hosted server. Locally every request
 * runs as you.
 */
const env = process.env
const database = env.DATABASE_URL?.trim()

function store() {
  if (!database) return fsStore({ dir: './content' })
  if (/^postgres(ql)?:\/\//.test(database)) return postgresStore({ url: database })
  return sqliteStore({ path: database.replace(/^(sqlite|file):/, '') })
}

function assets() {
  if (env.S3_BUCKET)
    return s3Assets({
      bucket: env.S3_BUCKET,
      region: env.S3_REGION ?? 'auto',
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      ...(env.S3_PUBLIC_URL ? { publicUrl: env.S3_PUBLIC_URL } : {}),
    })
  // Local files are committed with the site. A server keeps its own beside the database.
  if (!database) return fsAssets({ dir: './public/media', baseUrl: '/media' })
  const dir = env.MEDIA_DIR ?? './data/media'
  return fsAssets({ dir, stagingDir: `${dir}-staging`, baseUrl: '/media' })
}

/** A token kept in the environment, for a deployment that has nobody signed in yet. */
const adminToken = env.VANDRA_ADMIN_TOKEN_HASH
  ? [{ id: 'admin', name: 'Admin token', hash: env.VANDRA_ADMIN_TOKEN_HASH, scope: 'write' as const }]
  : []

export default defineConfig({
  schema,
  store: store(),
  assets: assets(),
  plugins: [
    tokenAuth({ tokens: adminToken }),
    ...(env.GITHUB_CLIENT_ID
      ? [
          githubAuth({
            clientId: env.GITHUB_CLIENT_ID,
            clientSecret: env.GITHUB_CLIENT_SECRET ?? '',
            secret: env.VANDRA_SECRET ?? '',
            allow: { users: (env.GITHUB_USERS ?? '').split(',').filter(Boolean) },
          }),
        ]
      : []),
  ],
  ...(env.VANDRA_ORIGINS ? { origins: env.VANDRA_ORIGINS.split(',') } : {}),
})
