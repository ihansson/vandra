# vandra-example-hosted

One project that runs in three of Vandra's deployment modes with no change to its files. The environment decides where content lives. The end-to-end suite in [`e2e/`](../../e2e) runs this project in every mode.

It has the M3 plugins on as well: GraphQL at `/plugins/graphql`, roles from `@vandracms/access-roles`, OpenID Connect sign-in and a webhook when the environment configures them, a translated `news` type in English and German, the Translations tab and screen in the Studio from `vandra.studio.ts`, and releases from `@vandracms/releases`, which group drafts that are previewed and published together. `npm run migrate` runs the content migrations in `migrations/`, `npm run typegen` writes `vandra.types.d.ts`, and `npm run build` writes the Studio to `dist/studio` as static files.

| Mode                  | Command                                      | Content lives in   | Who can edit         |
| --------------------- | -------------------------------------------- | ------------------ | -------------------- |
| A. Local files        | `npm run dev`                                | `content/`, in git | You, on this machine |
| C. Server, database   | `DATABASE_URL=./data/content.db npm start`   | SQLite or Postgres | Anyone with a login  |
| D. Embedded in an app | `DATABASE_URL=./data/content.db npm run app` | SQLite or Postgres | Anyone with a login  |

## Mode A: local files

```sh
npm run dev   # the Studio, API and MCP on http://127.0.0.1:4321, no login
```

This is the same as a project made with `npm create vandra`: published content is committed in `content/`, drafts stay in `.vandra/`.

## Mode C: a Vandra server with a database

Move the content into a database, then start the server:

```sh
npm run export -- ../archive                             # from content/
DATABASE_URL=./data/content.db npm run import -- ../archive
DATABASE_URL=./data/content.db VANDRA_ADMIN_TOKEN_HASH=sha256:... npm start
```

`vandra start` serves the Studio at `/studio/`, the API at `/v1/` with its OpenAPI document at `/v1/openapi.json`, and MCP at `/mcp`, on `0.0.0.0:$PORT`. A `DATABASE_URL` starting with `postgres://` uses Postgres, which several server instances can share. Anything else is the path of an SQLite file, for one instance.

## Mode D: embedded in an app

```sh
DATABASE_URL=./data/content.db VANDRA_ADMIN_TOKEN_HASH=sha256:... npm run app
```

`src/app.ts` is a small Node app that serves the site's pages itself and mounts the CMS at `/cms`: the Studio at `/cms/studio/`, the API at `/cms/v1/` and MCP at `/cms/mcp`. Its pages read content in-process from the same host the API uses, with no network hop. In a framework that already speaks `Request` and `Response` the mount is one file, for example a Next.js route handler:

```ts
// app/cms/[...vandra]/route.ts
import { createHandler } from '@vandracms/server'
import { downloadUrl } from '@vandracms/server/node'
import config from '@/vandra.config'

const handler = createHandler(config, { basePath: '/cms', download: downloadUrl })
export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as OPTIONS }
```

`src/node-http.ts` is the plain Node equivalent.

## Environment

| Variable                  | Meaning                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | `postgres://...` for Postgres, or an SQLite file path. Unset: local files (mode A)                                                                                                                                                    |
| `VANDRA_ADMIN_TOKEN_HASH` | The hash of a `write` API token, for a server nobody has signed in to yet. See below                                                                                                                                                  |
| `GITHUB_CLIENT_ID`        | With `GITHUB_CLIENT_SECRET`, `VANDRA_SECRET` and `GITHUB_USERS`, turns on GitHub sign-in                                                                                                                                              |
| `GITHUB_USERS`            | Comma-separated GitHub logins allowed to sign in                                                                                                                                                                                      |
| `OIDC_ISSUER`             | With `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `VANDRA_SECRET` and `OIDC_DOMAINS`, turns on OpenID Connect sign-in. The provider's groups `cms-admins`, `cms-editors` and `cms-authors` become the roles `admin`, `editor` and `author` |
| `OIDC_DOMAINS`            | Comma-separated email domains allowed to sign in, for verified emails only                                                                                                                                                            |
| `WEBHOOK_URL`             | With `WEBHOOK_SECRET`, sends a signed webhook on every document change                                                                                                                                                                |
| `MEDIA_DIR`               | Where uploads are kept on a server without a bucket. Default `./data/media`                                                                                                                                                           |
| `S3_BUCKET`               | With `S3_REGION`, `S3_ENDPOINT` and `S3_PUBLIC_URL`, keeps uploads in a bucket instead                                                                                                                                                |
| `VANDRA_ORIGINS`          | Comma-separated origins of other sites allowed to call the API from a browser                                                                                                                                                         |
| `VANDRA_PREVIEW_SECRET`   | Signs preview links (at least 32 characters) and turns preview on: the Studio's Preview, and one link for a whole release                                                                                                             |
| `PORT`, `HOST`            | Where the server listens. Defaults 4321 (mode C) or 3000 (mode D), on every interface                                                                                                                                                 |

To make an admin token and its hash:

```sh
node -e "import('@vandracms/auth-token').then(async (t) => { const token = t.newToken('admin'); console.log(token); console.log(await t.hashToken(token)) })"
```

Keep the token somewhere safe and give the server only the hash. Send it as `Authorization: Bearer <token>`. Anonymous visitors can read published content and nothing else.
