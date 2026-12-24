# 15. Interface freeze

What 1.0 promises not to break, and what it leaves free to change. [Section 11](11-packages-and-repository.md#versioning-and-stability) sets the rules: semantic versioning, and from 1.0 a breaking change to a frozen interface needs an RFC in `rfcs/` and a deprecation period of one major version. This section lists what those rules apply to.

## Frozen

| Interface | What exactly | Where it is specified | How a change is caught |
| --- | --- | --- | --- |
| **The document format** | Documents as JSON: system fields, references, asset field values, localised values, Portable Text and block keys. In the file store, the layout `content/<type>/<id>.json`, one sorted, pretty-printed document per file, without `_rev`, `_updatedAt` and `_updatedBy` | [Section 03](03-data-model.md), [section 06](06-connectors.md#the-file-store) | The end-to-end suite compares documents across stores |
| **The store interface**, version 1 | `DocumentStore` and `AssetStore` in `@vandracms/core`: their methods, the capability names, mutations and write results, `Unsupported`, `apiVersion: 1` | [Section 06](06-connectors.md) | The conformance kit, and `packages/core/api.md` |
| **The JSON query form** | `from`, `where` and its operators, `orderBy`, `select` and reference following, `limit`, `offset` and `cursor`, `count`, `search`, `locale` and `includeFallback`, `perspective`, `aggregate`, and the shape of results | [Section 05](05-queries.md) | Core's query tests, and the conformance kit for stores that run queries |
| **The HTTP routes**, `/v1` | `POST /v1/op/<name>`, `GET` and `POST /v1/query`, `GET /v1/documents/:id`, `PUT /v1/assets`, `GET /v1/assets/:id`, `GET /v1/events`, `GET /v1/openapi.json`, MCP at `/mcp`, and plugin routes under `/auth/` and `/plugins/<name>/`, including the image address `/plugins/images/<id>?t=…` that `@vandracms/client/image` writes into pages. Request and response bodies, the error body and its codes, `ETag`, cache tags and the cookie request rules | [Section 05](05-queries.md), [section 08](08-plugins-and-auth.md), [section 10](10-deployment-modes.md#security-baseline-for-hosted-modes) | The server's tests and the OpenAPI document |
| **The built-in operations** | Names, inputs and outputs of the operations every surface exposes (`documents.*`, `assets.*`, `schema.*`, `system.*`). They are what `/v1/op`, MCP and the client call | [Section 02](02-architecture.md), [section 09](09-content-lifecycle.md) | The operation registry's tests, and the OpenAPI document |
| **The plugin API** | `definePlugin`, `defineStudioPlugin`, `defineFieldType`, hooks, events and routes, across the three entry points | [Section 08](08-plugins-and-auth.md), [section 14](14-studio.md) | `api.md` reports |
| **Package exports** | The exports of every published package except `@vandracms/store-sql`, which is published only for the two stores that build on it, and `create-vandra`, which is a command | [Section 11](11-packages-and-repository.md) | Each package's `api.md`. `pnpm check` fails when the code and the report differ |
| **The CLI** | Command names, their flags and exit codes | [Section 11](11-packages-and-repository.md) | The CLI's tests |
| **Webhook requests** | The Standard Webhooks body and signature: the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers and what is signed, and the payload's fields. Receivers verify them with their own code | [Section 08](08-plugins-and-auth.md#webhooks), [section 09](09-content-lifecycle.md) | The webhooks plugin's tests |
| **The export archive**, version 1 | The manifest `vandra-export.json` and its `version`, the `content/`, `drafts/` and `assets/` folders. An archive written by any 1.x release imports into any later 1.x release | [Section 06](06-connectors.md) | The end-to-end suite, which exports and imports between every store |
| **Credentials on the wire** | API tokens `vat_<id>_<secret>`, preview tokens `vpt_…`, the `vandra-preview` query parameter, and the session cookie's name (`vandra_session`, `__Host-vandra_session` on HTTPS at `/`) | [Section 08](08-plugins-and-auth.md), [section 10](10-deployment-modes.md#security-baseline-for-hosted-modes) | The auth-token, preview and session tests |
| **MCP tools** | Tool names (`documents_history` and the rest) and their inputs. Agents and their saved prompts call them by name | [Section 07](07-ai-and-mcp.md) | The MCP server's tests |
| **The SQL stores' tables**, layout 1 | `@vandracms/store-sql`'s tables, which `store-sqlite` and `store-postgres` share. A new layout comes with an upgrade that `vandra migrate` runs, as the file store's does; a store already refuses a database written by a newer layout | [Section 06](06-connectors.md) | The store's layout guard and the conformance kit |

## Not a breaking change

Each of these can happen in a minor release:

- A new optional field in an input, a new field in an output, a new error detail.
- A new operation, route, query operator, capability, plugin hook or event.
- A new optional method on the store or asset store interface. A store that lacks it keeps working, as every optional method does today.
- A new check in the conformance kit for behaviour the spec already requires. A store that fails it had a bug.
- Content written by a later 1.x release that an earlier one cannot read, as long as it was written by a feature the earlier one did not have.

## Not frozen

These may change in any release, and the changelog says so:

- **GraphQL trails the JSON query form.** `@vandracms/graphql` is a read-only view generated from the schema. In 1.0 it has no aggregates ([section 05](05-queries.md#aggregates)) and no mutations. They may be added in a minor release; until then the JSON form is the complete query interface.
- **The local state folder.** What `.vandra/` holds besides drafts: the revision log, `stamps.json`, the journal, the lock and caches. Drafts kept there are documents in the frozen format. Losing the folder loses drafts and local history, never published content.
- **Text meant for people.** Error messages, CLI output, MCP tool descriptions and the Studio's wording. Codes and exit codes are frozen; sentences are not.
- **The Studio's look and its internals** beyond the plugin API: layout, components and styles. `@vandracms/ui`'s exports are frozen; its appearance is not.
- **Performance**, such as which queries a store runs itself and which core runs over its index. Results are frozen; the plan is not.
- **The stega marker.** The invisible characters that tie preview text to its field. `@vandracms/preview` encodes and decodes them in the same release, so a site and its preview script that are updated together keep working; a deployed preview page must not decode them with its own code.
- **The exact text of `vandra typegen`'s output.** The types it describes follow the schema and are frozen as the document format is; their formatting, ordering, comments and helper names may change. `vandra typegen --check` says when a committed file is out of date.

## Before the freeze

Two choices were settled before the format froze, because changing either later is a migration:

- **`_updatedAt` and `_updatedBy` are not in content files.** The file store keeps them beside the files, so two git branches that edit one document do not conflict on them ([section 06](06-connectors.md#the-file-store)). `vandra migrate` moves them out of files written by earlier versions.
- **GraphQL has no aggregates in 1.0**, as above. Adding them later is not a breaking change.
