# @vandracms/client

The typed client from spec section 05. One `createClient`, over HTTP or in-process, with the same query and write code in both.

```ts
import { createClient } from '@vandracms/client'
import type { Schema } from '../cms/schema'

// A frontend: HTTP to a running server.
const vandra = createClient<Schema>({ url: 'https://cms.example.com', locale: 'de' })

// A static build or server-side code: core in-process against the store.
import config from '../vandra.config'
const local = createClient({ config })
// Local preview: the dev server reads drafts as the local user, with source
// markers on the text so the page can open a field in the Studio when clicked.
const preview = createClient({ config, actor: 'local', perspective: 'draft', stega: true })

const posts = await vandra
  .from('post')
  .select({ title: true, author: { name: true } })
  .limit(10)
const settings = await vandra.singleton('settings')
const homepage = await vandra.singleton('homepage', { locale: 'de' })
await preview.documents.patch({ type: 'post', id }, (p) => p.set('title', 'New'))
```

| Piece        | Entry points                                              | Source                                                  |
| ------------ | --------------------------------------------------------- | ------------------------------------------------------- |
| The client   | `createClient`, `Client`, `referencedBy`                  | `src/client.ts`                                         |
| Singletons   | `client.singleton(name, { locale })`, `SingletonQuery`    | `src/singleton.ts`                                      |
| Typed writes | `DocumentsApi`, `PatchBuilder`, `TypedPatchStep`, `DocOf` | `src/types.ts`, `src/patch-builder.ts`                  |
| HTTP         | `httpTransport`, `GET_QUERY_LIMIT`                        | `src/http.ts`                                           |
| In-process   | `coreTransport`, and `configTransport` loaded on demand   | `src/transport.ts`, `src/in-process.ts`, `src/local.ts` |
| Images       | `@vandracms/client/image`: `imageFrame` and the adapters  | `src/image.ts`                                          |

The query builder itself is core's (`createQueryApi`). The client supplies the executor and the defaults.

## Images

`@vandracms/client/image` shows an asset field with the crop and focus point the editor set for that use. `imageFrame(asset, { width, height, fit })` works out the part of the source to keep (`rect`, in pixels) and the size to scale it to; an adapter writes that in a service's own form.

```ts
import { cloudflareImageUrl, cssFrame, imageFrame, imgixUrl, nextImage, srcSet } from '@vandracms/client/image'

const frame = imageFrame(post.cover, { width: 1200, height: 675 })
imgixUrl(frame, { format: 'webp' })              // ?rect=…&w=1200&h=675&fit=crop&fm=webp
cloudflareImageUrl(frame, { quality: 80 })       // /cdn-cgi/image/trim.left=…,width=1200,…/<src>
srcSet(frame, [600, 1200, 2400], imgixUrl)       // every width keeps the same part
<Image {...nextImage(frame, imgixUrl)} alt={post.cover.alt ?? ''} />
const { box, image } = cssFrame(frame)           // no service: CSS cuts the original
```

`vandraImageUrl` writes the address of the transform route that the `@vandracms/images` plugin serves (`/plugins/images/<asset id>`). The plugin takes signed addresses only, which its `imageSigner` makes on the server.

## Ways to make a client

| Option      | Runs                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `url`       | HTTP. With `token`, `headers`, `credentials` and `fetch`                                                                             |
| `config`    | In-process through `createHost(config)`, from `defineConfig` or its plain input. The schema type is inferred from it                 |
| `core`      | In-process over a core instance you made. The client does not close it. With `previewToken`, calls run as that token's preview actor |
| `transport` | Anything implementing `Transport`: `call(name, input)` and `query(form)`                                                             |

`locale` and `perspective` set defaults for every query and singleton read.

## What the HTTP client expects of the server

The spec names the routes but not the bodies. `@vandracms/server` should match this, and `test/fixtures.ts` has a stand-in server that does.

| Call                                           | Route                                             |
| ---------------------------------------------- | ------------------------------------------------- |
| Any operation                                  | `POST /v1/op/<name>`, the input as the JSON body  |
| A published query whose encoded form is ≤ 2 KB | `GET /v1/query?q=<encodeQuery(query)>`            |
| Any other query                                | `POST /v1/query`, the JSON query form as the body |
| `documents.get` in the published perspective   | `GET /v1/documents/:id`                           |

- A success body is the operation's output as JSON, unwrapped. For queries that is `{ items, count?, cursor? }`, and for `GET /v1/documents/:id` it is `{ document }`.
- A failure body is `{ "error": { code, message, path?, details? } }`. Suggested statuses: `validation` and `invalid_query` 400, `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` and `already_exists` 409, `unsupported` 501, the rest 500.
- An upload's `Content-Type` is its `mimeType`, or `application/octet-stream` when none was given, and it carries the header `Vandra-Upload: 1`, which a plain HTML form cannot send (the cookie request rules of section 10). Uploads as `base64` go through `POST /v1/op/assets.upload` like any operation.
- `q` is `canonicalJson(query)` (keys sorted at every depth, `undefined` left out) in UTF-8, base64url without padding. `encodeQuery`, `decodeQuery` and `canonicalJson` are in `@vandracms/core` so both ends use one implementation.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 05](../../spec/05-queries.md). Where the two differ, the specification is right and this list has a bug.

1. **The 2 KB limit is on the `q` parameter**, 2048 characters, not the whole URL.
2. **A failure is always a `VandraError`.** The server's error body is used when it has one, with the HTTP status added as `details.status`. Otherwise the code comes from the status (400 `validation`, 401, 403, 404, 409 `conflict`, 501 `unsupported`, else `internal`). A network failure is not turned into one: `fetch`'s own error comes through.
3. **The client also accepts a bare error shape as the body**, for proxies that strip the wrapper.
4. **`token` and `headers` may be functions, asked before every request**, so a frontend can refresh a token without making a new client. A token is sent as `Authorization: Bearer`. Every `POST` has `Content-Type: application/json`, which the cookie request rules need.
5. **`documents.query` through the client goes the same way as `.from()`**, so it gets `GET` caching too. `documents.get` uses its `GET` route only for the published perspective and an input of just `id`.
6. **In-process calls are anonymous unless the client is given an `actor`.** Anonymous reads published content only. A build that reads drafts, or a script that writes, passes an actor. With `publicRead: false` even published reads need one. Since the decision review (1.5), `actor: 'local'` is the one-word opt-in for local preview and scripts: calls run as the local user (core's `local`, or `localActor` when given), on a `local` host. It is refused when `NODE_ENV` is `production`, and with a `mode` other than `local`, when the client is made, not at the first call.
7. **A `config` client starts its host in `in-process` mode by default**, a mode core added for this. It needs no auth plugin, since in-process code authenticates no requests, and it does not claim the caller is the local user, as `local` did. `@vandracms/server` and `@vandracms/mcp` refuse an in-process host. `mode` overrides it.
8. **A `config` client loads core's server half with a dynamic import on first use.** A browser bundle that only uses `url` then does not carry the host, operations, validation and engine. Creating the client stays synchronous, and `close()` closes the host and its store.
9. **Several `config` clients over one config each make their own host.** They share the store, and stay in step only if the store watches or has a version token. Make one client and pass it around where that matters.
10. **Writes are the operation inputs, unchanged in shape**, so a call reads the same in the client, over HTTP and in MCP. Only the types are narrower: `create` takes `document` as the fields of `type`, takes `locale` only for types localised per document, and refuses `vandra.asset`.
11. **`get`, `patch`, `restore` and `createTranslation` take the type as a value**, as in `patch({ type: 'post', id, ... })`. The compiler infers the type from it, and the operations refuse a document of another type with a `validation` error at `type`. Without it, steps and results are untyped (`StoredDocument`). An explicit type argument without the value does not compile. `patch(target, (p) => p.set('title', 'New'))` builds the steps with `set`, `unset`, `insert`, `move` and `remove` on a field name, typed as the steps are, and `setIn`, `unsetIn`, `insertIn`, `moveIn` and `removeIn` on a deep path, checked by the server only. `remove` takes `expect`, the item as the writer saw it.
12. **Typed patch steps check paths of one field name** (value, `expect`, and for arrays the item of `insert`, plus `move` and `remove`). A longer path checks its first segment only. Deeper typing was left out to keep editor speed on large schemas.
13. **`Date` values in write inputs are sent as ISO strings** on every transport. The input types still say `string` for datetimes, since inference cannot tell them apart from other strings.
14. **`singleton(name, { locale })` takes the locale as an option**, the spec's form, required for singletons localised per document unless the client has a default locale. The option also takes `fallback` and `includeFallback`. The fallback chain picks the version, as for a field, and `fallback: false` gives the locale or `null`.
15. **`client.schema.*`, `client.system.*` and `client.documents.*` are built from lists that the types hold to the built-in operation names**, so a new built-in operation fails the build until it is added. Plugin operations are reached with `client.call(name, input)`, typed `unknown`.
16. **`client.query(form)` runs an untyped JSON query**, for code that already holds the JSON form.
17. **An upload's other inputs go in the query string of `PUT /v1/assets`**, with `fields` as JSON, since the body is the file. `mimeType` is also the request's `Content-Type`.
18. **`client.assets` is there on every client.** Whether an asset store is configured is the server's business, and `system.capabilities` reports it.
19. **A preview token is an ordinary bearer token over HTTP**: `createClient({ url, token: previewToken, perspective: 'draft' })`. In process it is `createClient({ core, previewToken, perspective: 'draft' })`, one client per request over a core instance the app keeps, since a client made from a `config` builds a whole host. The token is checked on first use, and one that has run out fails every call with `unauthenticated`.
20. **`client.actors.resolve`, `client.system.check`, `client.documents.preview`, `client.assets.requestUpload` and `client.assets.completeUpload`** are there on every client, like `client.assets`. Whether the server registers them is the server's business.
21. **`stega: true` is a default, like `perspective`**: it sets `stega` on every query the client builds, singletons included (spec section 09). It does not change result types. `stegaClean` and `stegaSources` are re-exported from core for code that compares a marked string or reads where it came from.
22. **`.aggregate()` needs nothing from the client.** It is core's typed builder, so a client made any way groups the same, and over HTTP it travels as an ordinary query, cacheable as `GET` in the published perspective.

23. **Images are a separate entry, `@vandracms/client/image`, that imports nothing**, so a site that does not import it carries none of it, and it runs in a browser, a build or an edge function alike.
24. **The frame is one rectangle and one output size.** `imageFrame` cuts the box's shape out of the crop itself, so every adapter only says "cut this, scale to that", which every service can do, and the result is the same on all of them. The focus point is still given, as fractions of the rectangle, for code that frames again (CSS `object-position`, a service's gravity).
25. **The reading of crop and focus point is the Studio's previews' reading**: the crop is cut first, then for `cover` the box's shape is centred on the focus point and pushed back inside the crop where it would leave it. A site shows what the editor saw.
26. **Rectangles are whole pixels, inside the image, at least one pixel each way.** A crop that leaves nothing on an axis, or values out of range, are read as no crop on that axis and clamped, rather than failing the page.
27. **Without the source's `width` and `height` nothing is cut.** The frame then has no `rect`, and the adapters fall back to the service's own cover with the focus point as its gravity (imgix's `fp-x`, Cloudflare's `gravity`, CSS `object-position`).
28. **`contain` may come out smaller than the box on one side**; `cover` is exactly the box. Neither refuses to enlarge: that is the service's choice.
29. **The Vandra route's address carries a plain transform: asset id, rectangle, width, height, format, quality.** No `fit`, since the rectangle already has the output's shape. Unsigned, these are query parameters, for a route limited to a list of sizes. Signed, the address carries one token `t`: core's signer over the same object (`vandraImageTransform`) for the purpose `vandra.images` (`IMAGE_SIGNING_PURPOSE`), so the route reads the transform back from the token and a token works for one asset and one size only. Signing is asynchronous and needs the secret, so it happens on the server; the helper takes the finished token.
30. **The address builders are plain functions of a frame and `{ quality, format }`** (`ImageAddress`), so `srcSet` and `nextImage` work with any of them, and a site can write its own for another service.
31. **An address builder given no asset id for the Vandra route throws a `TypeError`**, not a `VandraError`, since the entry imports nothing from core.

## Not here yet

`ETag` and `If-None-Match`, a helper that hashes and sends a file through the two-step upload (`assets.requestUpload` and `assets.completeUpload` are there as plain calls), and a per-request actor for one in-process client. For images: an Astro image service (Astro's `<Image>` has no way to pass a crop rectangle, so it needs a service of its own; until then use an address builder with a plain `<img>` or `cssFrame`).
