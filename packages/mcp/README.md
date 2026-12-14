# @vandra/mcp

The MCP surface of spec section 07. It exposes the operation registry as MCP tools, so an agent can do everything the Studio can, with the same permissions. Plugin operations appear as tools with no extra code.

```ts
import { createHost } from '@vandra/core'
import { serveStdio } from '@vandra/mcp'
import config from './vandra.config.ts'

// What `vandra mcp` does: a local project over stdin and stdout.
await serveStdio(createHost(config, { mode: 'local', localActor }), { root: projectDir })
```

| Piece               | Entry points                                                   | Source      |
| ------------------- | -------------------------------------------------------------- | ----------- |
| The server          | `createMcpServer(host, options)`, `agentActor`, `typesSummary` | `server.ts` |
| Stdio               | `serveStdio(host, options)`                                    | `stdio.ts`  |
| Upload by reference | `readProjectFile`, `downloadFile`, `isPrivateAddress`          | `files.ts`  |
| The usage guide     | `usageGuide`, the `vandra://guide` resource                    | `guide.ts`  |

`createMcpServer` knows nothing about a transport. `serveStdio` connects it to stdio. The hosted server will connect the same server to streamable HTTP at `/mcp` in M2, passing the actor its auth plugins found.

## What an agent sees

- **Tools**: one per operation the actor holds the permission for, named with dots turned into underscores (`documents_patchMany`). Operations the store cannot support are not registered by core, so they are not listed either. Each carries `readOnlyHint`, `destructiveHint` and `idempotentHint` from the operation definition.
- **Resources**: `vandra://schema`, the manifest as the actor may read it, and `vandra://guide`, a short usage guide that also tells the model to treat content as data.
- **Instructions** in the MCP handshake, pointing at the guide.

## Choices made where the spec was silent

These are open to change.

### Actors

1. **Over stdio the agent acts as the local user, under its own id.** The id is the local actor's plus `:mcp` (`local:mcp`, or `local:ian:mcp`), the kind is `agent`, and the name is the MCP client's name, as in "claude-code for Ada". The claims are the local user's, so the agent can do what the local user can, including publishing, which the M1 exit criterion needs. History then tells agent edits from the person's. `host.resolveActors` does not name this id yet.
2. **A hosted host needs an actor passed in.** An MCP connection carries no credentials of its own, so `createMcpServer` on a hosted host without `options.actor` answers every call with `unauthenticated`, and `serveStdio` refuses to start.
3. **The actor is fixed for the life of a connection.** It is worked out on the first request, once the client has said its name.

### Tools

4. **The tool list is the actor's `core.operationsFor(actor)`.** A tool the actor is not listed is answered as `forbidden` when it exists and `not_found` when it does not, before the operation runs.
5. **`openWorldHint` is false for every tool**, since every tool acts on this project's content. A `url` upload reaches out, but only to fetch a file the agent named.
6. **The document types are appended to the descriptions of `documents_query` and `documents_create`**: each type's name, description and, for up to 20 types, its fields with kind and whether they are required. With more types only the names are listed. This is how "descriptions are the prompt" reaches agents that never call `schema_get`. Types the actor cannot read, and `vandra.asset`, are left out.
7. **Results are returned as JSON text**, pretty-printed, with no `structuredContent` and no `outputSchema`. Core's output schemas are loose in places (documents are `object`) and clients that validate `structuredContent` against an output schema would refuse valid results.
8. **A failed call returns `isError: true` with `{ "error": { code, message, path, details } }`**, the same error shape as every other surface. Errors that are not Vandra errors become `internal` with their message.
9. **A query without `limit` gets a limit of 50** (`defaultLimit`), also when it passes a cursor, so following a cursor stays bounded. An explicit `limit` is never changed.
10. **`assets_get` does not offer `content: "stream"`**, which is for in-process callers. Asking for it is a `validation` error that points at `base64` or the URL.

### Uploads

11. **Any operation marked `binary` takes the file by reference.** Its `body` input is replaced with `filePath` (stdio only) and `url`, and `filename` becomes optional, taken from the path, the `Content-Disposition` header or the last segment of the address. Today that is `assets.upload`; a plugin's binary operation gets the same treatment. Passing more than one of `filePath`, `url` and `base64` is a `validation` error.
12. **`filePath` is offered only when the server has a project folder**, which `serveStdio` sets to the working directory unless told otherwise. A relative path is taken from that folder. Links are followed before the check, so a link inside the folder that points outside it is refused.
13. **Hidden files and anything inside a hidden folder are refused** (`.env`, `.git/…`, `.vandra/…`). Asset folders are often served publicly, and an agent misled by content it read must not be able to publish a secret by uploading it.
14. **The upload size limit is checked from the file's size before reading it**, and while downloading, so a large file is never read whole only to be refused. The limit is the config's `uploads.maxSize`, as in core.
15. **`url` is downloaded by the server's own downloader**, `downloadUrl` from `@vandra/server/node`, so MCP and HTTP uploads follow one set of rules (server choices 13 and 14): http and https only, no user name or password, up to five redirects, 30 seconds, and the size limit while reading. The content type comes from the response unless the call names one, and `application/octet-stream` is ignored in favour of the extension. Closes review 2.4, which found two copies of this code, the MCP one weaker.
16. **Private addresses are refused, on a local host too, unless the project opts in** with `uploads.allowPrivateUrls: true` in the config (or `allowPrivateUrls` on `createMcpServer`). Refused means loopback, private, link-local, carrier-grade NAT, documentation, multicast and reserved ranges, IPv4 and IPv6. The address is checked inside the socket's DNS lookup, so the address checked is the one connected to, which closes DNS rebinding. An agent misled by content it read could otherwise copy a service on this machine or network into a public folder (review 2.4).
17. **Choice 13 covers hidden files only.** `vandra.config.ts`, a `secrets.json` or anything else in the project folder that is not hidden can still be uploaded with `filePath`. Keep secrets in hidden files or outside the project folder.
18. **`createMcpServer` and `serveStdio` take a host or a `HostSource`**, a function asked for the host on every request, so `vandra mcp` can swap in a new host after the schema changes (decision review 5.3). The server declares `tools.listChanged`, and `toolsChanged()` sends the notification. `serveStdio` closes a host it was given when stdin closes, but not the hosts of a source, which belong to the source. An `in-process` host is refused.

### Not here yet

- **`vandra mcp` itself** belongs to the CLI, which loads `vandra.config.ts`, names the local actor from git config and calls `serveStdio`.
- **Streamable HTTP at `/mcp`** is M2, with the hosted server.
- **`richText: "markdown"`** arrives with the Markdown rich text work in core. Its input appears in the tools automatically when the operations accept it.
