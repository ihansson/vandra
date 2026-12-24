# @vandracms/assets-s3

An asset store that keeps uploaded files in an S3-compatible bucket: Amazon S3, Cloudflare R2, MinIO and others that speak the S3 API with Signature Version 4 (spec section 06). It is the asset store for hosted projects with a media library.

```ts
// vandra.config.ts
import { s3Assets } from '@vandracms/assets-s3'

export default defineConfig({
  schema,
  store,
  assets: s3Assets({
    bucket: 'my-site-media',
    region: 'eu-west-1',
    // Leave out for a private bucket: url() then returns signed, expiring URLs.
    publicUrl: 'https://media.example.com',
  }),
})
```

Cloudflare R2:

```ts
s3Assets({
  bucket: 'my-site-media',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  region: 'auto',
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
  publicUrl: 'https://media.example.com',
  // An R2 bucket with public access is public as a whole, so drafts wait in another bucket.
  stagingBucket: 'my-site-media-drafts',
})
```

| Option                   | Meaning                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `bucket`                 | The bucket published files are kept in. Required                                                                                |
| `region`                 | The region to sign for. Default `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1`. R2 takes `auto`                      |
| `endpoint`               | The service's address, for anything but Amazon S3. Default `https://s3.<region>.amazonaws.com`                                  |
| `pathStyle`              | `endpoint/bucket/key` rather than `bucket.endpoint/key`. Default true when `endpoint` is set                                    |
| `credentials`            | `{ accessKeyId, secretAccessKey, sessionToken? }`. Default `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`    |
| `prefix`                 | Prepended to every published key. Default `media/`, `''` for none                                                               |
| `publicUrl`              | Where the bucket's root is served publicly, such as a CDN. `url` is this plus `prefix` plus the key. Leave out for signed reads |
| `staging`                | Keep new uploads private until a document that uses them is published. Default true                                             |
| `stagingBucket`          | The bucket unpublished uploads wait in. Default `bucket`                                                                        |
| `stagingPrefix`          | Prepended to every unpublished key. Default `staging/`                                                                          |
| `uploadExpiresIn`        | Seconds a direct-upload URL works. Default 900                                                                                  |
| `readExpiresIn`          | Seconds a signed read URL works when `url` is not given `expiresIn`. Default 3600                                               |
| `cacheControl`           | Stored with each file. Default `public, max-age=31536000, immutable`, `''` for none                                             |
| `allowSvg`, `extensions` | As in `@vandracms/assets-fs`: SVG is refused by default, and more extensions can be added                                       |
| `fetch`                  | The fetch to send requests with. Default the global one                                                                         |

It declares `signedUpload`, `staging` (unless turned off) and `signedRead` (when there is no `publicUrl`). It has `stat`, `isPublished` and `keys`, so core confirms a direct upload without downloading it and `vandra check` finds missing, unused and unpublished files. It passes the asset store conformance kit in `@vandracms/connector-testkit`, in four set-ups (signed reads, public URL, no staging, staging bucket), against a fake S3 endpoint in `test/fake-s3.ts` that checks signatures, expiry, signed headers, payload hashes, checksums and lengths. The signer is checked against the worked examples in the S3 documentation. It has not been run against a real AWS or R2 account.

## Setting up the bucket

- **Keep the staging location private.** With the defaults, unpublished uploads are under `staging/` in the same bucket. On Amazon S3, give public read (a bucket policy, or a CloudFront origin) to `media/*` only. Where the bucket can only be public as a whole, as with an R2 public bucket or custom domain, set `stagingBucket` to a second, private bucket.
- **Allow the Studio's origin to upload (CORS).** Direct uploads are `PUT` requests from the browser carrying `Content-Type`, `Cache-Control` and `x-amz-checksum-sha256`. For example, on S3: `AllowedMethods: [PUT, GET]`, `AllowedOrigins: [https://cms.example.com]`, `AllowedHeaders: [content-type, cache-control, x-amz-checksum-sha256]`.
- **The keys need** `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:ListBucket` on the bucket (and the staging bucket).

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. **No AWS SDK.** Signature Version 4 is written in `src/sigv4.ts` (about 150 lines, `node:crypto` only), so the package has no dependency beyond core. It is checked against the six worked examples in the S3 documentation.
2. **A direct upload is a presigned `PUT`**, not a presigned `POST` form. It signs `Content-Length` (the announced size), `Content-Type`, `Cache-Control` and `x-amz-checksum-sha256` (the announced SHA-256, which S3 checks against the body), so S3 refuses any other file, a different length or a missing header. The returned `headers` leave out `Content-Length`, which the browser sets from the body and may not set itself. A stream body without a length fails. The URL works for 15 minutes.
3. **Staging is two locations, not ACLs or tags.** New files go under `stagingPrefix` (or into `stagingBucket`); `publish` copies the file to `prefix` and deletes the staged copy, `unpublish` does the reverse. ACLs are off by default on new S3 buckets and R2 has none, and object tags are not supported everywhere. A server-side copy is limited to 5 GB per file.
4. **The published prefix defaults to `media/` and staging to `staging/`**, so a bucket policy can make one public and not the other. With `prefix: ''`, `keys()` still lists each key once, since keys never contain `/`.
5. **`publicUrl` is the address of the bucket's root**, and `url` adds the prefix. With a `publicUrl` the store does not declare `signedRead` and `url` ignores `expiresIn`. Without one, `url` returns a presigned `GET` for an hour, which suits a private bucket and the Studio but not a static site that bakes URLs into pages: such sites should set `publicUrl`. `signedGetUrl(key, expiresIn)` signs a URL either way.
6. **The stored content type cannot make a file render as a page.** A type a browser would run (`text/html`, anything with `xml` or `javascript`, and `image/svg+xml` unless `allowSvg`) is stored as `application/octet-stream`, since the bucket sends the stored type back whatever the extension. Extensions are checked as in `@vandracms/assets-fs` (its decision 5).
7. **Files are stored with `Cache-Control: public, max-age=31536000, immutable`**, since a key is its content's hash and never changes.
8. **`put` of a key that is there already, published or staged, sends nothing**, and cancels a stream unread. A body in memory is sent with its SHA-256 as the signed payload hash, so S3 checks it arrived intact; a stream is sent as `UNSIGNED-PAYLOAD` with `meta.size` as its length.
9. **What S3 said goes to whoever runs the server, not to the caller.** A failed or refused request throws an `S3Error` with `status`, `s3Code` and `requestId`. It is not a `VandraError`, so `@vandracms/server` logs it and answers a plain internal error: the bucket and key stay out of API responses, and a refusal by S3 is never shown as the caller's own lack of permission. A missing key is `null` from `get` and `stat`, not an error. A request of a known size times out after `timeoutMs` (30 seconds by default), and a streamed upload does not.
10. **Credentials come from the options or the standard `AWS_*` variables**, and a store without them is refused at start. Instance roles, SSO profiles and credential files are not read. For those, pass `credentials` as a function that returns the current keys from your own provider: it is asked before every signature, so short-lived credentials are refreshed without a new store, and caching them is the function's business.
11. **Bucket addressing is virtual-hosted for Amazon S3 and path-style for any other `endpoint`**, overridable with `pathStyle`, because MinIO and many self-hosted services need path-style.
12. **A direct upload relies on the bucket to check the file.** The presigned PUT signs `x-amz-checksum-sha256`, and `assets.completeUpload` records the hash the browser announced. Amazon S3 enforces that header. This package's tests run against a stand-in, and R2 and MinIO have not been checked, so on those a person who may upload could store bytes under a hash that is not theirs. Use uploads through the server there until that is checked (spec section 13).
