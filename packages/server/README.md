# @vandracms/server

The HTTP surface of Vandra (spec sections 02, 05, 07 and 10). `createHandler` is a function from `Request` to `Response`, so it runs wherever those exist and mounts inside another app. The main entry imports nothing from Node. `@vandracms/server/node` has the Node parts: `serve`, which runs the handler on Node's HTTP server and is what `vandra dev` uses, and `downloadUrl`, the address-pinned download for upload by URL.

```ts
import { createHandler } from '@vandracms/server'
import { downloadUrl, serve } from '@vandracms/server/node'
import config from './vandra.config'

// Local: bound to 127.0.0.1, no login, every request runs as the local user.
const server = await serve(config, { port: 4321, localActor })

// Embedded (mode D), e.g. app/cms/[...vandra]/route.ts in Next.js on Node:
const handler = createHandler(config, { basePath: '/cms', download: downloadUrl })
export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as OPTIONS }
```

Both start from `createHost(config, options)` in `@vandracms/core` and accept a `Host` instead of a config. Every route ends in `host.core.call`, so permissions, validation and hooks are the operations layer's, the same as for MCP and in-process calls.

## Routes

Paths are relative to `basePath`.

| Route                          | What it does                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `POST /v1/op/<name>`           | Any registered operation. The body is its JSON input, the answer its output                          |
| `GET /v1/query?q=`             | `documents.query` with the query as `encodeQuery` writes it. Cacheable for the published perspective |
| `POST /v1/query`               | `documents.query` with the JSON form as the body. Never cacheable                                    |
| `GET /v1/documents/:id`        | `documents.get` in the published perspective. Cacheable                                              |
| `GET /v1/events`               | The change feed: server-sent `change` events with the ids of changed documents the caller can read   |
| `PUT /v1/assets`               | `assets.upload` with the file as a streamed body                                                     |
| `GET /v1/assets/:id`           | An asset's file by the asset's id, with the same read rules as documents                             |
| `GET /v1/openapi.json`         | The OpenAPI 3.1 document, listing the operations the caller may run                                  |
| `/mcp`, every method           | MCP over streamable HTTP, when the `mcp` option mounts it                                            |
| `/auth/...`, every method      | The auth plugin route of that exact path, through `host.route`                                       |
| `GET <asset store path>/<key>` | The file, when the asset store serves from a path on this server, such as `/media`                   |
| `OPTIONS` anything             | CORS preflight                                                                                       |

This matches what `@vandracms/client` expects (its README, "What the HTTP client expects of the server"): a success body is the output unwrapped, a failure body is `{ "error": { code, message, path?, details? } }`, with `validation` and `invalid_query` 400, `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` and `already_exists` 409, `unsupported` 501 and the rest 500.

## Options

| Option             | Meaning                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `mode`             | `local` or `hosted`, as for `createHost`. `createHandler` defaults to `hosted`, `serve` to `local`. An `in-process` host is refused |
| `localActor`       | The local user, named by the CLI from git config                                                                                    |
| `basePath`         | Where the handler is mounted, such as `/cms`                                                                                        |
| `cacheControl`     | `Cache-Control` for anonymous published reads on `GET` routes. Default `no-cache`                                                   |
| `allowedHosts`     | Names besides localhost that a local server answers to                                                                              |
| `maxBodySize`      | Largest JSON body, default 10 MB. Uploads use the config's `uploads` limits                                                         |
| `serveAssets`      | Serve asset files from the store's path. Default true                                                                               |
| `download`         | Downloads a file for an upload by URL. Required for it on a hosted server; `serve` uses `downloadUrl`                               |
| `onError`          | Called with every fault answered with a 5xx                                                                                         |
| `mcp`              | Mounts MCP at `/mcp`: given the host, returns `{ handle(request), close? }`, such as `{ handle: createMcpHandler(host) }`           |
| `port`, `hostname` | `serve` only. Defaults 4321 and `127.0.0.1`. A hosted server binds to any address                                                   |
| `publicUrl`        | `serve` only. The public origin behind a TLS proxy, such as `https://cms.example.com`                                               |
| `wrap`             | `serve` only. Puts something in front of the handler, as `vandra dev` does for the Studio                                           |

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 02](../../spec/02-architecture.md) and [section 10](../../spec/10-deployment-modes.md). Where the two differ, the specification is right and this list has a bug.

### Routes and bodies

1. **The bodies are the client's**: output unwrapped, errors wrapped in `error`, statuses as listed above. Errors the server raises itself use a few more statuses: 405 for a wrong method (code `unsupported`, with `Allow`), 413 for a body over the limit and 415 for a body that is not JSON (both code `validation`).
2. **`POST /v1/op/<name>` takes every operation, reads included**, and its answers are `no-store`. Only the two `GET` routes are cacheable.
3. **An empty `POST` body is the input `{}`**, so `system.info` needs no body.
4. **`GET /v1/query` decodes `q` with core's `decodeQuery`** and does not insist the JSON is canonical. Canonical keys are the client's way of sharing cache entries, not a rule the server needs.
5. **`GET /v1/query` with `perspective: 'draft'` is allowed**, answered `no-store` and without an `ETag`. The client sends drafts by `POST`.
6. **`GET /v1/documents/:id` for a document that does not exist answers 200 with `{ document: null }`**, as the operation does, tagged `id:<id>` so a later publish purges it.
7. **Errors that are not `VandraError`s are answered with a generic message**, and the real one goes to `onError`, because it may name files or hosts. `VandraError` messages are shown as core wrote them.
8. **`assets.get` with `content: 'stream'` is refused over HTTP**, since a stream cannot be JSON.
9. **The OpenAPI document is at `GET /v1/openapi.json`** (decisions 33 to 36). `schema.get`, `system.info` and `system.capabilities` are operations and reachable at `/v1/op/`.

### Uploads

10. **`PUT /v1/assets` takes the other inputs in the query string**: `filename` (required), `mimeType`, `id`, and `fields` as JSON. Without `mimeType`, the request's `Content-Type` is used unless it is `application/octet-stream`. A new asset answers 201, an existing one 200.
11. **An upload by URL is `POST /v1/op/assets.upload` with `url` instead of `base64`.** Core takes only bytes and base64, so the server downloads the file and passes the bytes. `filename` defaults to the response's `Content-Disposition`, else the URL's last path segment, and `mimeType` to the response's `Content-Type`.
12. **The upload permission is checked before anything is downloaded**, so nobody can use the server to fetch files they may not keep.
13. **Downloads refuse loopback, private, link-local, carrier-grade NAT, documentation, multicast and reserved addresses, on a local server too, unless the config sets `uploads.allowPrivateUrls: true`**. IPv4 and IPv6, including IPv4 written as IPv6, and `localhost` by name. The address list is plain code in `addresses.ts`, so every downloader and runtime uses the same one. `downloadUrl` (`@vandracms/server/node`) checks inside the socket's DNS lookup, so the address checked is the one connected to and a name cannot change between check and fetch. Redirects are followed by hand, five at most, and each hop is checked again. `@vandracms/mcp` uses the same `downloadUrl`, so there is one implementation.
14. **Downloads time out after 30 seconds** and stop as soon as they pass the config's `uploads.maxSize`.

### Serving asset files

15. **Files are served when the asset store's `url` is a path**, learnt once by asking it for the URL of a probe key. `@vandracms/assets-fs` gives `/media/<key>`. The path is matched on the full request path, not below `basePath`, because that is the URL the store hands out. Where the site or framework serves that folder itself, as in modes A and D, those requests never reach the handler and none of decisions 16 and 17 apply to them, which is why unpublished files are not in that folder (`assets-fs` decision 8) and SVG is off there by default (`assets-fs` decision 5). Decision 31 is the route that works in those set-ups.
16. **A file is found through its asset document, read as the caller**, so the read rules apply: a file whose asset is still a draft is served only to someone who may read drafts, and anyone else gets 404 (or 401 where reading needs a login at all). Without this a hosted server would leak unpublished uploads to anyone who guessed nothing more than a hash.
17. **The `Content-Type` is the asset document's `mimeType`**, the stored type spec section 10 asks for. Files get `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` with `sandbox`, so an SVG or a mislabelled HTML file cannot run script on the server's origin. Both routes send them.
18. **A published file read anonymously is `public, max-age=31536000, immutable`**, since its name is its content. Anything else is `private, no-store`.

### Caching

19. **`Vandra-Cache-Tags` is a comma-separated list**, type tags first and sorted, then id tags. Over 8 KB the list keeps every type tag and drops id tags from the end, because type tags are what refresh lists on publish and CDNs cut long headers.
20. **Type tags come from the query and from the result.** The queried types, the targets of every reference the selection follows (a reference selected as `true` reads only `_ref` and adds nothing), the types of `$referencedBy` lookups, `vandra.asset` whenever an asset field is read, and the `_type` of every document in the result. Id tags are every `_id` in the result. Over-tagging is preferred: a tag too many purges early, a tag too few leaves a page stale.
21. **`POST /v1/query` answers carry cache tags too**, though they are `no-store`, for proxies that cache by tag on their own rules.
22. **`ETag`s are weak.** When the store declares the `version` capability, the tag is a hash of the version token, the actor and the request, and a matching `If-None-Match` is answered 304 without running the read. Otherwise it is a hash of the body. `@vandracms/store-fs` declares `version` while it watches its folder, which it does by default.
23. **`Cache-Control` is `options.cacheControl` (default `no-cache`) for anonymous published reads, `private, <that>` for reads with credentials, and `no-store` for draft reads and everything else.** Reads vary on `Authorization` and `Cookie`. A local server's requests all run as the local user, so its reads are all `private`.

### Request rules

24. **A local server answers only requests whose `Host` is `localhost`, `*.localhost`, `127.0.0.1` or `[::1]`**, plus `allowedHosts`. A local server trusts whoever reaches it, and without this a page anywhere could point its own name at 127.0.0.1 (DNS rebinding) and be same-origin with it.
25. **`serve` refuses to bind a local server to anything but a loopback address.**
26. **Every `POST` body must be `application/json`, and every `PUT /v1/assets` must carry `Vandra-Upload: 1`**, with or without credentials. A plain HTML form can send neither, and a script elsewhere cannot without a preflight, which CORS refuses. The spec asks this of cookie requests. Asking it of all of them leaves no exception to get wrong, and it also protects a local server, where no credentials at all is full access.
27. **A `POST` or `PUT` without an `Authorization` header that carries an `Origin` must come from the server's own origin or one listed in `origins`. One that carries a cookie must carry an `Origin`.** The server does not know which auth plugin used a cookie, so any request with one is treated as cookie-authenticated. Token requests are exempt, as the spec says.
28. **CORS answers only origins listed in `origins`**, with credentials allowed, `ETag` and `Vandra-Cache-Tags` exposed, and a preflight cached for ten minutes. A preflight from any other origin is a 403 with no CORS headers.
29. **`/auth/` routes are the plugin's business**, including their method and body rules. The JSON and Origin rules above do not apply to them, so an OAuth callback can be a plain redirect.

### Added later

30. **A hosted `createHandler` refuses upload by URL unless it is given a `download`**, with a 501 `unsupported` error that names `downloadUrl` from `@vandracms/server/node`. A local one falls back to `fetchDownload()`, which runs anywhere but cannot pin addresses: `fetch` does not say which address it connects to, so it refuses private IP literals and local names but not a public name that resolves to a private address. On Node, pass `download: downloadUrl`, as `serve` does (decision 13). Off Node, a hosted server can pass `fetchDownload()` knowingly, or leave upload by URL off.
31. **`GET /v1/assets/:id` serves an asset's file by its id, below `basePath`** (spec section 06, review 1.4). Core hands out this URL, as `${basePath}/v1/assets/<id>`, for an unpublished upload on a store with the `staging` capability, and for every file under `publicRead: false` when the store cannot sign URLs. The handler sets core's `assetRoute` when it creates the host. When you pass it a `Host` you made yourself under a `basePath`, give `createHost` the same `assetRoute`. In a hosted Studio an image request carries no `Authorization` header, so draft images there load with the login's session cookie. Local mode is unaffected, since every request runs as the local user.
32. **`serve` and `downloadUrl` live at `@vandracms/server/node`, and the main entry imports nothing from Node** (spec section 02, review 2.5), so Deno and edge runtimes can load `createHandler` as written. `isPrivateAddress` is plain code and stays in the main entry. This moved `serve` out of `@vandracms/server`, so imports of it change.

### Added in M2

33. **The OpenAPI document is generated per request from `core.operationsFor(actor)`**, so it lists what the caller may run, as the MCP tool list and `system.info` do: anonymous callers see the reads, an editor's token also sees the writes. Every operation is a `POST /v1/op/<name>` path whose `operationId` is the MCP tool name (`documents_create`), tagged by its first segment, with `x-vandra-permission`, `x-vandra-mutates`, `x-vandra-destructive` and `x-vandra-idempotent`. The `GET` query and document routes, `PUT /v1/assets`, `GET /v1/assets/{id}` and `/mcp` are listed when they exist.
34. **Inputs are shown as JSON takes them over HTTP**: `assets.upload` without its in-process `body` and with `url`, and `assets.get` without `content: "stream"`, which the server refuses (decision 8).
35. **The document is OpenAPI 3.1**, whose schemas are JSON Schema 2020-12, so the registry's schemas go in unchanged. The `servers` entry is `basePath`. Security lists anonymous and `bearer`, since cookies are an auth plugin's own.
36. **It is cached like a read**: an `ETag` from its body, a 304 on a match, `Cache-Control` as for published reads, varying on `Authorization` and `Cookie`.
37. **`/mcp` is a mount point, not an implementation.** `createHandler` takes `mcp: (host) => ({ handle, close? })`, and `@vandracms/server` does not depend on `@vandracms/mcp` (which imports `downloadUrl` from here). The mount gets every method at exactly `<basePath>/mcp`, `OPTIONS` included, with the body unread. Only a local server's `Host` check runs first: the mount authenticates, applies the `Origin` rule and answers CORS itself, as `createMcpHandler` does, and its response is passed on untouched. Without a mount, `/mcp` is a 404 that says so. `vandra dev` and `vandra start` mount `createMcpHandler` with the pinned downloader.
38. **`serve` binds a hosted server wherever it is told.** Refusing to start without an auth plugin is core's (`createHost` in hosted mode, unless `auth: 'none'`), so it applies to `createHandler` in an embedded app too, and happens before anything listens. Only a local server is held to loopback (decision 25).
39. **`publicUrl` is for a server behind a proxy that ends TLS.** Each request is read as addressed to that origin (its URL and `Host`), so a browser's `Origin: https://cms.example.com` matches the server's own origin and the same-site Studio passes decision 27. Only the origin of the address is used. `X-Forwarded-*` headers are not read, since trusting them depends on the proxy.
40. **`Handler.close()` closes the MCP mount and then the host.** `serve`'s `close` calls it. When `serve` fails to start, it closes what it created, but not a `Host` the caller passed in, which `vandra dev` reuses on the next port.
41. **The two-step upload needs no route of its own.** `assets.requestUpload` and `assets.completeUpload` are operations at `/v1/op/`, registered only when the asset store signs uploads (`@vandracms/assets-s3`). The browser sends the file straight to the URL with the headers the first step returns, so the bucket's CORS rules, not this server's, decide whether a Studio on another origin may upload. `test/hosted.test.ts` runs the flow end to end over HTTP.

42. **`onError` gets server faults only**: thrown values that are not `VandraError`s, and `VandraError`s answered with a 5xx other than `unsupported`. A 501 `unsupported` is an expected answer, such as the Studio probing `documents.preview` on a server without preview settings, and is not logged.
43. **The change feed is `GET /v1/events`** (spec section 09), a `text/event-stream` that starts with `ready` (`{ drafts }`) and then sends `change` with `{ ids }`. Changes come from `core.changes`, which hears of every write made through this core and, on a store with `watch`, of writes made elsewhere; they are gathered for 100 ms. Each batch is run through `documents.query` as the caller, in the draft perspective when the caller may read drafts, and only the ids that come back are sent, so roles, a preview token's one draft and hidden types all apply. A comment every 25 seconds keeps proxies from closing it. CORS for this route alone also allows the config's `preview.origin`, since it only reads ids. `serve` cancels the stream when the client goes away.

### Added after the core review

44. **A conditional read checks access before it answers 304.** The version shortcut skips the read, and the read is where access is checked, so the shortcut asks `core.operationsFor(actor)` first. `If-None-Match: *` is not a match: nobody holds "any version" of a query result.
45. **An `Authorization` header exempts a request from the Origin rule only where it signs the caller in.** On a local server the header signs in nobody, so the Origin rule applies in full. Beside a cookie it is not the only credential, so the rule applies too.
46. **Open change feeds are capped**: 30 for one actor and 1000 for a server, answered with 429 and `Retry-After`. Each stream runs a query for every batch of changes. Other rate limiting is still the host's.
47. **Every JSON response carries `X-Content-Type-Options: nosniff`.**
48. **6to4, Teredo and IPv4-translated addresses count as private** for upload by URL, since each wraps an IPv4 address the check would otherwise not see.

## Not here yet

Rate limiting, which spec section 10 leaves to the host or a plugin, and reading `X-Forwarded-*` headers (decision 39).
