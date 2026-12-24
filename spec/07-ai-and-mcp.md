# 07. AI and MCP

An AI agent is a first-class client with exactly the same reach as the Studio. `@vandracms/mcp` exposes the operation registry as an MCP server, so anything a person can do in the UI an agent can do through tools.

## How it is exposed

| Mode | Transport | Started by |
| --- | --- | --- |
| Local project | MCP over stdio | `vandra mcp`, added to a coding agent's MCP config |
| Hosted | MCP over streamable HTTP at `/mcp` on the Vandra server | The server, behind the same auth plugins as the HTTP API |

`npm create vandra` writes the MCP entry for the local project into the repository (`.mcp.json`), so a coding agent opened in the project can read and edit content immediately.

## Tools

Tools are generated from operations, so plugin operations appear automatically. A tool's name is the operation name with dots replaced by underscores. The built-in set:

| Tool | Purpose |
| --- | --- |
| `schema_get` | The manifest: types, fields, descriptions, constraints |
| `system_capabilities` | What the configured store and plugins support |
| `documents_query` | Run a JSON query |
| `documents_get` | One document by id, in a chosen perspective |
| `documents_createTranslation`, `documents_translations` | Start a language version of a document, and report translation status per locale |
| `documents_create`, `documents_patch`, `documents_patchMany`, `documents_delete` | Writes. Patches are field-level and carry the values they expect to replace, which are checked whether or not `ifRev` is sent |
| `documents_validate` | Check a document or patch without writing it |
| `documents_publish`, `documents_unpublish`, `documents_discardDraft` | Move between draft and published |
| `documents_history`, `documents_restore` | When the store has history |
| `assets_upload`, `assets_get` | Binary content |
| `assets_requestUpload`, `assets_completeUpload` | A signed upload straight to the asset store, when the store signs them |
| `system_check` | What `vandra check` reports: drift, dangling references, asset files, waiting drafts |
| `actors_resolve` | Names for the actor ids in history |
| `system_info`, `system_permissions` | Which logins exist and who the caller is, and what the caller may do |
| `documents_usedBy` | The documents that reference a document or an asset, anywhere inside them |
| `documents_preview` | The preview link for a document, when the config has `preview` |

Each tool carries the standard MCP annotations, taken from the operation definition: read-only for queries, destructive for deletes and unpublishing, idempotent where repeating the call is harmless. Clients use these to decide what needs confirmation.

The tool list is filtered by the actor's permissions and the store's capabilities. An agent with a read-only token sees only the read tools.

The MCP server also publishes the schema manifest and a short usage guide as MCP resources, for clients that load context up front.

## Design rules for agent use

1. **Errors are structured.** A validation failure returns the field path, the rule and the expected shape, so an agent can correct and retry without guessing.
2. **Every write to a document supports dry run.** `dryRun: true` makes every check the real call makes and returns the result without touching the store. That covers create, patch, restore, publish, unpublish, discarding a draft and delete, whose dry run says what still refers to the document. An upload has none: a file is either sent or not.
3. **Patches, not whole documents.** Field-level patches keep agent edits small, reviewable and safe against concurrent human edits.
4. **Agents are actors.** A hosted agent authenticates with a scoped token, and a local one is its own actor, `local:<name>:mcp`. The id is recorded on every write, so history shows who or what changed each field.
5. **Agent writes can be confined to drafts.** A token scope of `draft` lets an agent prepare changes that a person publishes. This is the default scope for new tokens.
6. **Descriptions are the prompt.** Schema descriptions flow into tool documentation, so the agent learns the content model from the schema itself.
7. **Results are bounded.** Query tools apply a default limit and return a cursor, so one call cannot flood an agent's context.

## Uploading assets

Putting a file's bytes inside a tool call would consume an agent's whole context for one image, so `assets_upload` takes the file by reference.

| Argument | Available in | Behaviour |
| --- | --- | --- |
| `filePath` | Local stdio only | Reads the file from disk. The path must be inside the project folder, and hidden files are refused |
| `url` | Both modes | The server downloads the file, with the address it checked pinned for the download. Only public addresses are allowed, locally too unless `uploads.allowPrivateUrls` is set, and a size limit applies (25 MB by default) |
| `base64` | Both modes | Accepted only for small files, 256 KB by default |

Over HTTP, uploads are a streamed request body to `PUT /v1/assets`, not JSON. Where the asset store supports signed uploads, the Studio uses a two-step flow instead: `assets.requestUpload` returns a URL the browser uploads to directly, and `assets.completeUpload` creates the asset document. Large files then never pass through the Vandra server.

## Rich text for agents

Rich text is stored as Portable Text, which is precise but tedious for a model to write in full. Agents have two better options, both available on HTTP as well as MCP.

**Markdown in and out.** Any operation that reads or writes a rich text field accepts `richText: 'markdown'`. On output, core serialises the field to Markdown, with custom blocks written as fenced directives that round-trip. On input, core parses the Markdown and validates it against the field's allowed styles and blocks.

Writing Markdown back must not discard the identity of unchanged blocks, or every edit would look like a rewrite of the whole field and would collide with anyone else's change. So core reconciles: it compares the incoming blocks with the stored ones, keeps the `_key` of every block whose content is unchanged, and turns the difference into a minimal patch. An agent that reads an article, changes one sentence and writes it back produces a one-block change.

A whole field written back as Markdown must carry `ifRev`, the revision the agent read, when the field already has content. The comparison only shows what differs from a stored copy, not who changed it. Without the revision, a paragraph someone else corrected after the agent read the article would look like the agent's own change and be put back as the agent read it. With `ifRev`, core compares against the copy the agent actually read, so the usual merge rules of [section 09](09-content-lifecycle.md) apply, and a block the agent removes is only removed if nobody else has changed it. A write without `ifRev` is refused with an error that says to send it or to patch single blocks. Single-block patches and writes to an empty field do not need it.

**Block patches.** For a targeted edit, an agent patches a single block by its `_key`, exactly as it would patch a page builder block. The block's new content can itself be given as Markdown.

## Bulk work

Agents are often asked for changes across many documents, such as rewriting every meta description. Two operations support this without one tool call per document:

- `documents.patchMany` takes a list of patches and applies them atomically where the store has transactions, and reports per-document results where it does not.
- `documents.query` with `select` lets the agent fetch only the fields it needs across the whole set.

## What core does not do

Core does not call a language model, hold a provider API key or ship a chat panel. Features that generate content inside the Studio, such as drafting alt text or translating a field, are plugins that bring their own provider. Vandra stays free to run and neutral about which AI is used.

## Schema changes by agents

In a local project the schema is a TypeScript file, so a coding agent changes the content model by editing `schema.ts` like any other code. The `schema_get` tool and the compiler give it feedback, and `vandra check` reports any existing content that no longer fits. `vandra mcp` reloads the schema on the next request after such an edit and tells the agent the tools changed. No special schema-editing API is needed.

## Safety

Content returned to an agent was written by other people, and some of it (a form submission, a comment) may be written by strangers. Telling a model to treat it as data is good practice and is done in the usage guide, but it is not a security boundary. The boundaries are permissions:

- **Tokens are scoped by type as well as by action.** A token can be limited to named document types, so an agent that edits posts cannot read form submissions or change redirect rules. Types a token cannot read are absent from its schema and its query results.
- **Deletes and publishes are separate permissions from edits**, so a token can be allowed to draft but never to remove or go live.
- **The hosted MCP endpoint has no anonymous write access** under any configuration. An anonymous request is answered 401 unless `allowAnonymous` is set, and then sees only the read tools for published content. A refused token is a 401 too, not a tool error, so a client can tell a bad token from a failed call.
- **MCP over HTTP is stateless.** Every request carries its own credentials, so a revoked token stops working on the next request and the endpoint scales with nothing shared. The cost is that the server cannot send notifications over HTTP, so a client lists the tools again when it reconnects.
- **Tool annotations mark destructive tools**, so MCP clients can require a person's confirmation for them.
