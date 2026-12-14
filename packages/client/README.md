# @vandra/client

The typed client from spec section 05. One `createClient`, over HTTP or in-process, with the same query and write code in both.

```ts
import { createClient } from '@vandra/client'
import type { Schema } from '../cms/schema'

// A frontend: HTTP to a running server.
const vandra = createClient<Schema>({ url: 'https://cms.example.com', locale: 'de' })

// A static build or server-side code: core in-process against the store.
import config from '../vandra.config'
const local = createClient({ config })

const posts = await vandra
  .from('post')
  .select({ title: true, author: { name: true } })
  .limit(10)
const settings = await vandra.singleton('settings')
await local.documents.patch<'post'>({ id, patch: [{ set: { path: ['title'], value: 'New' } }] })
```

| Piece        | Entry points                                             | Source                             |
| ------------ | -------------------------------------------------------- | ---------------------------------- |
| The client   | `createClient`, `Client`, `referencedBy`                 | `src/client.ts`                    |
| Singletons   | `client.singleton(name, locale?)`, `SingletonQuery`      | `src/singleton.ts`                 |
| Typed writes | `DocumentsApi`, `CreateInput`, `TypedPatchStep`, `DocOf` | `src/types.ts`                     |
| HTTP         | `httpTransport`, `GET_QUERY_LIMIT`                       | `src/http.ts`                      |
| In-process   | `coreTransport`, and `configTransport` loaded on demand  | `src/transport.ts`, `src/local.ts` |

The query builder itself is core's (`createQueryApi`). The client supplies the executor and the defaults.

## Ways to make a client

| Option      | Runs                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| `url`       | HTTP. With `token`, `headers`, `credentials` and `fetch`                                                             |
| `config`    | In-process through `createHost(config)`, from `defineConfig` or its plain input. The schema type is inferred from it |
| `core`      | In-process over a core instance you made. The client does not close it                                               |
| `transport` | Anything implementing `Transport`: `call(name, input)` and `query(form)`                                             |

`locale` and `perspective` set defaults for every query and singleton read.

## What the HTTP client expects of the server

The spec names the routes but not the bodies. `@vandra/server` should match this, and `test/fixtures.ts` has a stand-in server that does.

| Call                                           | Route                                             |
| ---------------------------------------------- | ------------------------------------------------- |
| Any operation                                  | `POST /v1/op/<name>`, the input as the JSON body  |
| A published query whose encoded form is ≤ 2 KB | `GET /v1/query?q=<encodeQuery(query)>`            |
| Any other query                                | `POST /v1/query`, the JSON query form as the body |
| `documents.get` in the published perspective   | `GET /v1/documents/:id`                           |

- A success body is the operation's output as JSON, unwrapped. For queries that is `{ items, count?, cursor? }`, and for `GET /v1/documents/:id` it is `{ document }`.
- A failure body is `{ "error": { code, message, path?, details? } }`. Suggested statuses: `validation` and `invalid_query` 400, `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` and `already_exists` 409, `unsupported` 501, the rest 500.
- An upload's `Content-Type` is its `mimeType`, or `application/octet-stream` when none was given, and it carries the header `Vandra-Upload: 1`, which a plain HTML form cannot send (the cookie request rules of section 10). Uploads as `base64` go through `POST /v1/op/assets.upload` like any operation.
- `q` is `canonicalJson(query)` (keys sorted at every depth, `undefined` left out) in UTF-8, base64url without padding. `encodeQuery`, `decodeQuery` and `canonicalJson` are in `@vandra/core` so both ends use one implementation.

## Choices made where the spec was silent

These are open to change.

1. **The 2 KB limit is on the `q` parameter**, 2048 characters, not the whole URL.
2. **A failure is always a `VandraError`.** The server's error body is used when it has one, with the HTTP status added as `details.status`. Otherwise the code comes from the status (400 `validation`, 401, 403, 404, 409 `conflict`, 501 `unsupported`, else `internal`). A network failure is not turned into one: `fetch`'s own error comes through.
3. **The client also accepts a bare error shape as the body**, for proxies that strip the wrapper.
4. **`token` and `headers` may be functions, asked before every request**, so a frontend can refresh a token without making a new client. A token is sent as `Authorization: Bearer`. Every `POST` has `Content-Type: application/json`, which the cookie request rules need.
5. **`documents.query` through the client goes the same way as `.from()`**, so it gets `GET` caching too. `documents.get` uses its `GET` route only for the published perspective and an input of just `id`.
6. **In-process calls are anonymous unless the client is given an `actor`.** Anonymous reads published content only. A build that reads drafts, or a script that writes, passes an actor. With `publicRead: false` even published reads need one.
7. **A `config` client starts its host in `local` mode by default**, because in-process code authenticates no requests and a `hosted` host refuses a config with no auth plugin. `mode` overrides it.
8. **A `config` client loads core's server half with a dynamic import on first use.** A browser bundle that only uses `url` then does not carry the host, operations, validation and engine. Creating the client stays synchronous, and `close()` closes the host and its store.
9. **Several `config` clients over one config each make their own host.** They share the store, and stay in step only if the store watches or has a version token. Make one client and pass it around where that matters.
10. **Writes are the operation inputs, unchanged in shape**, so a call reads the same in the client, over HTTP and in MCP. Only the types are narrower: `create` takes `document` as the fields of `type`, takes `locale` only for types localised per document, and refuses `vandra.asset`.
11. **`get`, `patch`, `restore` and `createTranslation` are typed by a type argument**, as in `patch<'post'>(...)`, because their inputs carry an id, not a type. The argument is not checked at run time. Without it, steps and results are untyped (`StoredDocument`).
12. **Typed patch steps check paths of one field name** (value, `expect`, and for arrays the item of `insert`, plus `move` and `remove`). A longer path checks its first segment only. Deeper typing was left out to keep editor speed on large schemas.
13. **`Date` values in write inputs are sent as ISO strings** on every transport. The input types still say `string` for datetimes, since inference cannot tell them apart from other strings.
14. **`singleton(name)` takes a locale as its second argument, required for singletons localised per document** unless the client has a default locale. The fallback chain picks the version, as for a field, and `fallback: false` gives the locale or `null`.
15. **`client.schema.*`, `client.system.*` and `client.documents.*` are built from lists that the types hold to the built-in operation names**, so a new built-in operation fails the build until it is added. Plugin operations are reached with `client.call(name, input)`, typed `unknown`.
16. **`client.query(form)` runs an untyped JSON query**, for code that already holds the JSON form.
17. **An upload's other inputs go in the query string of `PUT /v1/assets`**, with `fields` as JSON, since the body is the file. `mimeType` is also the request's `Content-Type`.
18. **`client.assets` is there on every client.** Whether an asset store is configured is the server's business, and `system.capabilities` reports it.

## Not here yet

The signed two-step upload (`assets.requestUpload`, `assets.completeUpload`), `ETag` and `If-None-Match`, and a per-request actor for one in-process client.
