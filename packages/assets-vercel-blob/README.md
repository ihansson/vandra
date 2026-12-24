# @vandracms/assets-vercel-blob

An asset store that keeps uploaded files in [Vercel Blob](https://vercel.com/docs/vercel-blob) (spec section 06). It is the asset store for a project whose server and Studio run on Vercel, where a function cannot keep files on disk and cannot take a request body over 4.5 MB.

A Blob store is public or private as a whole, chosen when it is created. Use a public store for site media, with a second, private store for uploads that are not published yet:

```ts
// vandra.config.ts
import { vercelBlobAssets } from '@vandracms/assets-vercel-blob'

export default defineConfig({
  schema,
  store,
  assets: vercelBlobAssets({
    access: 'public',
    // The main store's credentials default to BLOB_READ_WRITE_TOKEN, or OIDC with BLOB_STORE_ID.
    staging: { token: process.env.BLOB_DRAFTS_READ_WRITE_TOKEN },
  }),
})
```

Or one private store, which keeps drafts under a second prefix and serves every file through signed, expiring URLs:

```ts
vercelBlobAssets({ access: 'private' })
```

| Option                          | Meaning                                                                                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access`                        | `'public'` or `'private'`, as the store was created. Required                                                                                                                                                                      |
| `token`, `storeId`, `oidcToken` | The main store's credentials. Default as in `@vercel/blob`: OIDC with `BLOB_STORE_ID` on Vercel, else `BLOB_READ_WRITE_TOKEN`                                                                                                      |
| `prefix`                        | Prepended to every published path. Default `media/`, `''` for none                                                                                                                                                                 |
| `staging`                       | Where unpublished uploads wait. A private store: `true` (default), under `staging/`. A public store: `{ token }` or `{ storeId }` of a second, private store, with an optional `prefix`. `false` makes every upload public at once |
| `publicUrl`                     | Public store: where files are served from, such as a domain in front of the store. Default `https://<store id>.public.blob.vercel-storage.com`                                                                                     |
| `directUploads`                 | Let the Studio upload straight to Blob. Default true                                                                                                                                                                               |
| `uploadExpiresIn`               | Seconds a direct-upload URL works. Default 900                                                                                                                                                                                     |
| `readExpiresIn`                 | Private store: seconds a read URL works when `url` is not given `expiresIn`. Default 3600                                                                                                                                          |
| `cacheMaxAge`                   | Seconds browsers and the CDN may cache a file. Default one year; Blob's minimum is 60                                                                                                                                              |
| `allowSvg`, `extensions`        | As in `@vandracms/assets-fs`: SVG is refused by default, and more extensions can be added                                                                                                                                          |

It declares `signedUpload` (unless `directUploads: false`), `staging` (unless `staging: false`) and `signedRead` (for a private store). It has `stat`, `isPublished` and `keys`, so `vandra check` finds missing, unused and unpublished files. It passes the asset store conformance kit in `@vandracms/connector-testkit` in four set-ups (private store, public store with a drafts store, public store without staging, private store with neither staging nor direct uploads) against a stand-in for the Blob API in `test/fake-blob.ts`, which keeps files in memory, refuses what Blob refuses and checks presigned URLs as Blob does. It has not been run against a real Blob store.

## Setting up the stores

- **Create the stores** in the Vercel dashboard (Storage, then Blob) or with `vercel blob create-store <name> --access public|private`, and connect them to the project. Connecting the main store sets `BLOB_READ_WRITE_TOKEN` (or `BLOB_STORE_ID` for OIDC). A second store needs its own variable: give its token a name of your own, such as `BLOB_DRAFTS_READ_WRITE_TOKEN`, and pass it as `staging.token`.
- **Direct uploads need no CORS setup.** The Studio sends the file to Vercel's Blob API, as `@vercel/blob/client` does, and Vercel answers browsers from any origin.
- **What it costs.** Blob bills simple and advanced operations. `put` and `stat` look a file up first (`head`), and a direct upload is read back once through the server to check its hash, which is data transfer as well as a read.

## `npm audit`

`@vercel/blob` brings in `@vercel/oidc`, which pins `@vercel/cli-config` to a version that pins `zod@4.1.11`, and that version of zod has a high-severity advisory (GHSA-mrhx-c7xc-m3w5, fixed in 4.6.6). `npm audit` reports it for any project that installs this package. As of December 2026 the newest `@vercel/blob` (2.9.0) and `@vercel/oidc` (3.8.10) still bring it in. Nothing in Vandra passes input to that copy of zod, which only `@vercel/cli-config` uses. To silence the report, add an override in your project's `package.json`:

```json
{ "overrides": { "@vercel/cli-config": { "zod": "^4.6.6" } } }
```

(`pnpm.overrides` with `"@vercel/cli-config>zod": "^4.6.6"` for pnpm.)

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. **Built on `@vercel/blob`, not on the HTTP API.** The Blob API is not documented apart from the SDK, its authentication has three forms (read-write token, OIDC with a store id, presigned delegation) and it is versioned by a header the SDK sets. So this package calls the SDK's `put`, `head`, `get`, `del`, `copy`, `list`, `issueSignedToken` and `presignUrl`, and passes each store's credentials through unchanged, so the SDK's own defaults (OIDC on Vercel, `BLOB_READ_WRITE_TOKEN` elsewhere) apply. The `client` option swaps those functions, for tests only.
2. **`access` is required.** A store is public or private as a whole and the SDK refuses a mismatch. Guessing would turn a configuration mistake into a failure on the first upload.
3. **Drafts are private, so a public store needs a second store.** A public store cannot hold a private file, so with `access: 'public'` the store refuses to start unless `staging` names a second, private store, or says `false`. There is no silent default that makes drafts public. A private store keeps drafts under `staging/` in itself. Publishing within one store is Blob's own `copy`; across two stores the file is streamed through the server (`get` then `put`), which takes as long as the file.
4. **A direct upload is checked against its hash before it counts.** Blob's presigned `PUT` can fix the path, the largest size and the content type, but not a checksum, and the key is the hash, so core cannot trust the browser's word (spec section 06). The URL writes only to `incoming/<key>` in the private store (or the main store when staging is off). `stat`, which `assets.completeUpload` calls, finds a file there, reads it once, checks its SHA-256 against the key, then moves it to where `put` would have put it. A mismatch deletes the file and refuses the upload with a `validation` error. `get` does not see `incoming/`; `keys` does, so `vandra check` reports abandoned uploads. `signedUploadUrl` refuses a key that is not made from a hash.
5. **The presigned upload is scoped as tightly as Blob allows:** one path, `maximumSizeInBytes` set to the announced size, `allowedContentTypes` set to the one stored type, for 15 minutes. Core then checks the exact size with `stat`. The returned headers are what `@vercel/blob/client` sends with a presigned upload: `x-api-version`, `x-vercel-blob-access`, `x-vercel-blob-store-id` and `x-content-type`. `BLOB_API_VERSION` is the API version of the `@vercel/blob` release this package is built against, and a test fails when an upgrade changes it.
6. **Paths are the key under a prefix, never suffixed.** `addRandomSuffix` is always off, since the key is the content hash. Writes pass `allowOverwrite: true`, because a file already at that path holds the same bytes; `put` looks up the published and draft paths first and sends nothing when the file is there.
7. **A public URL is built, not looked up.** It is `https://<store id>.public.blob.vercel-storage.com/<prefix><key>`, with the store id read from the credentials as `@vercel/blob` reads it, so `url` costs no request. `publicUrl` replaces the origin, for a domain in front of the store. Without a store id or a `publicUrl` a public store refuses to start.
8. **A private store's `url` is a presigned `GET`**, an hour by default. One read grant for the whole store (`issueSignedToken` with `pathname: '*'`) is fetched and reused until it would expire, and each URL is signed for its own path locally, so listing a page of assets asks Blob once. Static sites that bake URLs into pages should use a public store.
9. **Server reads skip the CDN cache** (`useCache: false`), so a file deleted, published or unpublished a moment ago is not read from a stale copy. Public readers still go through the CDN.
10. **The stored content type cannot make a file render as a page**, and extensions are checked, as in `@vandracms/assets-s3` (its decision 6). Files are cached for a year, since a key never changes. From 100 MB a file is sent with the SDK's multipart upload, which retries each part.
11. **What Blob said goes to whoever runs the server, not to the caller.** A failed call throws a `VercelBlobError` that names what was being done, with the SDK's error as its `cause`. It is not a `VandraError`, so `@vandracms/server` logs it and answers a plain internal error. A missing file is `null` from `get` and `stat`, not an error.
