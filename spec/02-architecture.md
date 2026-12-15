# 02. Architecture

Vandra is four layers: clients, surfaces, core and connectors. Each layer talks only to the one below it, and every layer except core is replaceable.

```
  Clients      Studio      Typed client      CLI      AI agents
                  |              |             |           |
  Surfaces       HTTP        in-process       MCP      (GraphQL)
                  \              |             |           /
  Core          operations · schema · validation · query engine
                access checks · plugin host
                                 |
  Connectors        document store        asset store
                 (files, SQLite,           (folder, S3)
                  Postgres, ...)
```

| Layer | What it is | Ships as |
| --- | --- | --- |
| Clients | Studio (editing UI, [section 14](14-studio.md)), the typed client used by frontends, the CLI, and AI agents | `@vandra/studio`, `@vandra/client`, `vandra` |
| Surfaces | Transports that expose operations: in-process calls, HTTP, MCP, and optionally GraphQL | `@vandra/server`, `@vandra/mcp`, `@vandra/graphql` |
| Core | Schema, validation, the operations layer, the query engine, access checks, the plugin host | `@vandra/core` |
| Connectors | Document stores and asset stores | `@vandra/store-*`, `@vandra/assets-*` |

The frontend (any client), the backend (core plus a surface) and the data store (a connector) are independent packages that meet at two interfaces: the operation registry above core and the store interface below it.

## One query interface for every store

Content may be stored as files, as rows or behind an API. Clients never see the difference. Every read goes through the JSON query form described in [section 05](05-queries.md), and core answers it the same way on every store: it pushes down what the store can execute and evaluates the rest itself. The typed client, the HTTP surface, MCP and GraphQL are all front ends to that one form.

## The operations layer

An operation is a named function with a typed input, a typed output and a required permission. Examples are `documents.query`, `documents.patch`, `documents.publish` and `assets.upload`. Core registers the built-in operations and plugins register more.

```ts
import { defineOperation, s } from '@vandra/core'

export const publish = defineOperation({
  name: 'documents.publish',
  description: 'Make the current drafts of one or more documents the published versions, atomically where the store allows.',
  input: s.object({
    documents: s.array(s.object({ id: s.string(), ifRev: s.string().optional() })).min(1),
    force: s.boolean().optional(),
  }),
  output: s.object({ published: s.array(s.object({ id: s.string(), rev: s.string() })) }),
  permission: 'documents.publish',
  mutates: true,
  destructive: false,
  idempotent: true,
  requires: ['drafts'],            // store capabilities this operation needs
  async run(ctx, input) {
    /* ctx.store, ctx.schema, ctx.actor */
  },
})
```

Surfaces are generated from the operation registry:

- The HTTP surface maps each operation to `POST /v1/op/<name>`. Read operations also get cacheable `GET` routes, for example `GET /v1/documents/:id` and `GET /v1/query?q=<encoded query>`. An OpenAPI 3.1 document is generated from the same registry, for each request, so it lists the operations the caller may run, as the MCP tool list does.
- The MCP surface maps each operation to a tool, using the operation description and input schema as the tool definition and the `mutates`, `destructive` and `idempotent` flags as MCP tool annotations.
- The in-process surface calls the operation directly.

This is what guarantees API and MCP parity. There is nowhere else to put behaviour, and a CI test fails if the Studio calls anything that is not a registered operation.

An operation whose `requires` list is not met by the configured store is not registered. It is absent from HTTP, MCP and the Studio alike, so clients never see a feature that cannot work.

### Operation names

Names are dot-separated segments of letters and digits, such as `documents.discardDraft`. Underscores are not allowed. An MCP tool name is the operation name with each dot replaced by an underscore (`documents_discardDraft`), so the mapping is reversible and two operations can never collide as tools. A plugin's operations must start with the prefix the plugin reserves.

### Binary input

Operations take JSON, with one exception. An operation may declare a binary body, which the HTTP surface accepts as a streamed request body and the MCP surface accepts as a file path or URL. `assets.upload` is the only built-in operation that does. See [section 07](07-ai-and-mcp.md).

## One request, end to end

1. A surface receives a call and hands the raw request to the auth plugins, which return an actor or reject.
2. Core resolves the operation and validates the input against its schema.
3. Core asks the access policy. For a write, the policy sees the actor, the operation and the affected document. For a read, the policy returns a filter that core merges into the query. See [section 08](08-plugins-and-auth.md).
4. `before` hooks run. The operation executes against the store through the connector interface.
5. For queries, core pushes down whatever the store supports and evaluates the remainder in memory.
6. `after` hooks run. For a write, `committed` hooks then run once for each document the call changed, and the call resolves when they have returned ([section 08](08-plugins-and-auth.md)). The typed result is returned through the surface.

Errors at any step use one structured shape (`code`, `message`, `path`, `details`) on every surface.

## Configuration

A project has two required files and one optional file. The split is what keeps secrets and server code out of the browser and out of the frontend's type graph.

| File | Contains | Imported by |
| --- | --- | --- |
| `schema.ts` | Types, fields, locales, and the schema half of any plugin. No server code, no secrets | Everything, including frontends (as a type) |
| `vandra.config.ts` | The store, the asset store, server plugins, secrets from the environment | The server and the CLI only |
| `vandra.studio.ts` (optional) | Studio plugins: custom inputs, views and tools | The Studio build only |

```ts
// vandra.config.ts
import { defineConfig } from 'vandra'
import { fsStore } from '@vandra/store-fs'
import { fsAssets } from '@vandra/assets-fs'
import { schema } from './schema'

export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
  plugins: [],
})
```

Moving to a hosted database changes the `store`, `assets` and `plugins` lines and nothing else:

```ts
export default defineConfig({
  schema,
  store: postgresStore({ url: process.env.DATABASE_URL! }),
  assets: s3Assets({ bucket: 'site-media', publicUrl: 'https://media.example.com' }),
  plugins: [tokenAuth(), githubAuth({ clientId, clientSecret }), roles({ /* ... */ })],
})
```

`vandra.config.ts` is never imported by browser code. The Studio learns the schema from the manifest over HTTP, and learns which logins exist from the `system.info` operation. A frontend imports only the `Schema` type from `schema.ts`.

## Runtime requirements

- Core, the server and the client are ESM-only TypeScript with no Node-specific imports. The server entry point is a function from `Request` to `Promise<Response>`, which every current JavaScript runtime and framework can mount.
- Core and the server keep no module-level mutable state. Everything lives on the instance returned by `createHandler(config)`, so several isolated instances can run in one process.
- Connectors may depend on a runtime. `@vandra/store-fs` needs a file system, so it runs on Node, Bun and Deno but not on Workers.
- The minimum Node version is 22.13, and at 1.0 it will be the oldest release line still in maintenance.
- `@vandra/server` imports nothing from Node at its main entry. `serve`, which starts a Node HTTP server, and the address-pinned URL downloader are at `@vandra/server/node`.

## What core deliberately does not contain

| Concern | Where it lives |
| --- | --- |
| Login, sessions, user accounts | `auth` plugins |
| Roles and permissions beyond the default policy | `access` plugins |
| Persistence | Store connectors |
| Binary storage and image transforms | Asset connectors and plugins |
| Calling a language model | Plugins that bring their own provider |
| Webhooks, translation workflow UI | First-party plugins |
| Scheduled publishing | A plugin, not yet written ([section 09](09-content-lifecycle.md)) |
| Rendering content | The user's frontend |
