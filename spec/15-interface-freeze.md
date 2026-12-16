# 15. Interface freeze

What 1.0 promises not to break, and what it leaves free to change. [Section 11](11-packages-and-repository.md#versioning-and-stability) sets the rules: semantic versioning, and from 1.0 a breaking change to a frozen interface needs an RFC in `rfcs/` and a deprecation period of one major version. This section lists what those rules apply to.

## Frozen

| Interface | What exactly | Where it is specified | How a change is caught |
| --- | --- | --- | --- |
| **The document format** | Documents as JSON: system fields, references, asset field values, localised values, Portable Text and block keys. In the file store, the layout `content/<type>/<id>.json`, one sorted, pretty-printed document per file, without `_rev`, `_updatedAt` and `_updatedBy` | [Section 03](03-data-model.md), [section 06](06-connectors.md#the-file-store) | The end-to-end suite compares documents across stores |
| **The store interface**, version 1 | `DocumentStore` and `AssetStore` in `@vandra/core`: their methods, the capability names, mutations and write results, `Unsupported`, `apiVersion: 1` | [Section 06](06-connectors.md) | The conformance kit, and `packages/core/api.md` |
| **The JSON query form** | `from`, `where` and its operators, `orderBy`, `select` and reference following, `limit`, `offset` and `cursor`, `count`, `search`, `locale` and `includeFallback`, `perspective`, `aggregate`, and the shape of results | [Section 05](05-queries.md) | Core's query tests, and the conformance kit for stores that run queries |
| **The HTTP routes**, `/v1` | `POST /v1/op/<name>`, `GET` and `POST /v1/query`, `GET /v1/documents/:id`, `PUT /v1/assets`, `GET /v1/assets/:id`, `GET /v1/events`, `GET /v1/openapi.json`, MCP at `/mcp`, and plugin routes under `/auth/`. Request and response bodies, the error body and its codes, `ETag`, cache tags and the cookie request rules | [Section 05](05-queries.md), [section 08](08-plugins-and-auth.md), [section 10](10-deployment-modes.md#security-baseline-for-hosted-modes) | The server's tests and the OpenAPI document |
| **The built-in operations** | Names, inputs and outputs of the operations every surface exposes (`documents.*`, `assets.*`, `schema.*`, `system.*`). They are what `/v1/op`, MCP and the client call | [Section 02](02-architecture.md), [section 09](09-content-lifecycle.md) | The operation registry's tests, and the OpenAPI document |
| **The plugin API** | `definePlugin`, `defineStudioPlugin`, `defineFieldType`, hooks, events and routes, across the three entry points | [Section 08](08-plugins-and-auth.md), [section 14](14-studio.md) | `api.md` reports |
| **Package exports** | The exports of every published package except `@vandra/store-sql`, which is published only for the two stores that build on it, and `create-vandra`, which is a command | [Section 11](11-packages-and-repository.md) | Each package's `api.md`. `pnpm check` fails when the code and the report differ |
| **The CLI** | Command names, their flags and exit codes | [Section 11](11-packages-and-repository.md) | The CLI's tests |

## Not a breaking change

Each of these can happen in a minor release:

- A new optional field in an input, a new field in an output, a new error detail.
- A new operation, route, query operator, capability, plugin hook or event.
- A new optional method on the store or asset store interface. A store that lacks it keeps working, as every optional method does today.
- A new check in the conformance kit for behaviour the spec already requires. A store that fails it had a bug.
- Content written by a later 1.x release that an earlier one cannot read, as long as it was written by a feature the earlier one did not have.

## Not frozen

These may change in any release, and the changelog says so:

- **GraphQL trails the JSON query form.** `@vandra/graphql` is a read-only view generated from the schema. In 1.0 it has no aggregates ([section 05](05-queries.md#aggregates)) and no mutations. They may be added in a minor release; until then the JSON form is the complete query interface.
- **The local state folder.** What `.vandra/` holds besides drafts: the revision log, `stamps.json`, the journal, the lock and caches. Drafts kept there are documents in the frozen format. Losing the folder loses drafts and local history, never published content.
- **Text meant for people.** Error messages, CLI output, MCP tool descriptions and the Studio's wording. Codes and exit codes are frozen; sentences are not.
- **The Studio's look and its internals** beyond the plugin API: layout, components and styles. `@vandra/ui`'s exports are frozen; its appearance is not.
- **Performance**, such as which queries a store runs itself and which core runs over its index. Results are frozen; the plan is not.

## Before the freeze

Two choices were settled before the format froze, because changing either later is a migration:

- **`_updatedAt` and `_updatedBy` are not in content files.** The file store keeps them beside the files, so two git branches that edit one document do not conflict on them ([section 06](06-connectors.md#the-file-store)). `vandra migrate` moves them out of files written by earlier versions.
- **GraphQL has no aggregates in 1.0**, as above. Adding them later is not a breaking change.
