import { roles } from '@vandracms/access-roles'
import { fsAssets } from '@vandracms/assets-fs'
import { s3Assets } from '@vandracms/assets-s3'
import { githubAuth } from '@vandracms/auth-github'
import { oidcAuth } from '@vandracms/auth-oidc'
import { tokenAuth } from '@vandracms/auth-token'
import { graphql } from '@vandracms/graphql'
import { images } from '@vandracms/images'
import { releases } from '@vandracms/releases'
import { fsStore } from '@vandracms/store-fs'
import { postgresStore } from '@vandracms/store-postgres'
import { sqliteStore } from '@vandracms/store-sqlite'
import { webhooks } from '@vandracms/webhooks'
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
 * runs as you. GraphQL is always on, at `/plugins/graphql`; roles decide what
 * a signed-in person may do; releases group drafts that are published
 * together; a webhook is sent on every change when `WEBHOOK_URL` is set;
 * resized images are served at `/plugins/images` when `VANDRA_IMAGES_SECRET`
 * is set.
 *
 * Preview links, which open the site's pages with drafts, are on when
 * `VANDRA_PREVIEW_SECRET` is set: it signs them.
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

function preview() {
  if (!env.VANDRA_PREVIEW_SECRET) return {}
  return {
    preview: {
      urls: {
        page: (doc: object) => ('slug' in doc && typeof doc.slug === 'string' ? `/${doc.slug}` : null),
      },
      secret: env.VANDRA_PREVIEW_SECRET,
    },
  }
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
    ...(env.OIDC_ISSUER
      ? [
          oidcAuth({
            issuer: env.OIDC_ISSUER,
            clientId: env.OIDC_CLIENT_ID ?? '',
            clientSecret: env.OIDC_CLIENT_SECRET ?? '',
            secret: env.VANDRA_SECRET ?? '',
            label: env.OIDC_LABEL ?? 'Sign in',
            // Everyone the provider signs in from these domains, with roles from its groups.
            allow: { domains: (env.OIDC_DOMAINS ?? '').split(',').filter(Boolean) },
            roles: {
              claim: 'groups',
              map: { 'cms-admins': ['admin'], 'cms-editors': ['editor'], 'cms-authors': ['author'] },
            },
            // Only for a provider and a server on localhost over http, as in the end-to-end suite.
            ...(env.OIDC_INSECURE_COOKIES === '1' ? { secureCookies: false } : {}),
          }),
        ]
      : []),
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
    // A signed-in person holds the roles their sign-in gives them, and nothing without one.
    // API tokens keep their scope, and the local user of `vandra dev` is an admin.
    roles(),
    graphql(),
    // Resized images at /plugins/images, at addresses signed with this secret.
    ...(env.VANDRA_IMAGES_SECRET ? [images({ secret: env.VANDRA_IMAGES_SECRET })] : []),
    releases(),
    ...(env.WEBHOOK_URL
      ? [webhooks({ endpoints: [{ name: 'site', url: env.WEBHOOK_URL, secret: env.WEBHOOK_SECRET ?? '' }] })]
      : []),
  ],
  ...preview(),
  ...(env.VANDRA_ORIGINS ? { origins: env.VANDRA_ORIGINS.split(',') } : {}),
})
