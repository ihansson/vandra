# Operations, lifecycle and access

The operations layer of spec section 02, the content lifecycle of section 09 and the access rules of section 08. Everything a surface can do goes through `createCore(config).call(name, input, { actor })`.

```ts
import { createCore } from '@vandracms/core'

const core = createCore({ schema, store })
await core.call('documents.create', { type: 'post', document: { title: 'Hello' } }, { actor })
await core.call('documents.publish', { documents: [{ id }] }, { actor })
```

| Piece                    | Entry points                                                                       | Source                                               |
| ------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Input schemas            | `s`, `InputSchema`, `Infer`                                                        | `input.ts`                                           |
| Defining operations      | `defineOperation`, `toolName`, `operationName`                                     | `define.ts`                                          |
| The registry             | `createRegistry`, `OperationInfo`                                                  | `registry.ts`                                        |
| Access                   | `AccessPolicy`, `defaultAccess`, `combineAccess`, `ANONYMOUS_ACTOR`, `READ_DRAFTS` | `access.ts`                                          |
| The instance             | `createCore`, `Core`, `OperationHooks`                                             | `core.ts`                                            |
| Built-in operations      | `builtinOperations`                                                                | `builtin.ts`, `system.ts`, `documents/`, `assets.ts` |
| References in a document | `collectReferences`, `toStoredForm`                                                | `walk.ts`                                            |

## One call, end to end

1. The operation is looked up. An unknown name is `not_found`. One the store cannot support is `unsupported`.
2. The input is checked against the operation's schema.
3. The actor must hold the operation's permission.
4. `before` hooks run. A hook may return a new input, which is checked again.
5. An operation that can return draft content also needs `documents.readDrafts`.
6. The operation runs. It applies the read rule to what it reads and the write rule to each document it changes.
7. `after` hooks run with the output and the events.

## Built-in operations

| Operation                                                            | Permission         | Needs                              |
| -------------------------------------------------------------------- | ------------------ | ---------------------------------- |
| `schema.get`                                                         | `schema.read`      |                                    |
| `system.capabilities`                                                | `system.read`      |                                    |
| `documents.query`, `documents.get`                                   | `documents.read`   |                                    |
| `documents.create`, `documents.createTranslation`                    | own name           |                                    |
| `documents.patch`, `documents.patchMany`, `documents.validate`       | own name           |                                    |
| `documents.publish`, `documents.unpublish`, `documents.discardDraft` | own name           | `drafts`                           |
| `documents.delete`                                                   | `documents.delete` |                                    |
| `documents.history`, `documents.restore`                             | own name           | `history`                          |
| `assets.upload`                                                      | own name           | an asset store                     |
| `assets.get`                                                         | `documents.read`   | an asset store                     |
| `assets.requestUpload`, `assets.completeUpload`                      | `assets.upload`    | an asset store with `signedUpload` |
| `documents.preview`                                                  | own name           | `preview` in the config            |
| `actors.resolve`                                                     | `actors.read`      |                                    |
| `documents.usedBy`                                                   | `documents.read`   |                                    |
| `system.check`                                                       | own name           |                                    |

`documents.get`, `documents.query`, `documents.create`, `documents.createTranslation`, `documents.patch`, `documents.patchMany` and `documents.validate` take `richText: 'markdown'`. See [`../rich-text/README.md`](../rich-text/README.md).

## Assets

```ts
const core = createCore({ schema, store, assets: fsAssets({ dir: './public/media' }) })
const { asset, url } = await core.call(
  'assets.upload',
  { filename: 'team.jpg', body: bytes, fields: { alt: 'The team' } },
  { actor },
)
```

`assets.upload` takes the file as `body` (a `Uint8Array`, `ArrayBuffer`, `Blob` or `ReadableStream`, for in-process and HTTP callers) or as `base64` (a string or a `data:` URL, for small files). It hashes the file, puts it in the asset store under `assetKey(hash, filename)`, then creates the `vandra.asset` document in the working perspective. On a store with drafts that is a draft, which `documents.publish` publishes with the first document that uses it. `assets.get` returns the document and its URL, and on request the file as base64 or a stream. Limits are set with `uploads: { maxSize, maxBase64 }` in the config.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../../../spec/README.md), here [section 02](../../../../spec/02-architecture.md), [section 07](../../../../spec/07-ai-and-mcp.md), [section 08](../../../../spec/08-plugins-and-auth.md) and [section 09](../../../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

### The registry and the pipeline

1. **`s` is its own small builder**, not the field builder `f`. It describes JSON input, checks it with structured errors and produces JSON Schema for tool definitions. `null` is never accepted where a value is expected.
2. **An operation name needs at least two segments**, each starting with a letter. Two names that differ only by case are rejected.
3. **Plugin operations may not use the prefixes `documents`, `assets`, `schema`, `system` or `vandra`.** `definePlugin` ties a plugin's operations to the prefix it reserved.
4. **A request with no credentials runs as `ANONYMOUS_ACTOR`** (`id: 'anonymous'`), so a policy always receives an actor. A missing permission is `unauthenticated` for that actor and `forbidden` for anyone else.
5. **Hooks are plain objects on the config** (`{ operations?, before?, after? }`). The plugin host feeds them. An `after` hook that throws does not fail the call. The error goes to `onHookError`, which logs by default.
6. **Output is not checked at run time.** The output schema is there for types and documentation.
7. **`core.engine` applies no permissions.** Surfaces use `documents.query`, or `core.executor({ actor })` for the typed builder.

### Access

8. **A policy has three parts**: `permits(actor, permission)`, `read(actor, type, { perspective })` and `write(actor, operation, { id, type, stored, proposed })`. The spec shows `read` and `write`. `permits` is how a policy grants permissions such as `documents.readDrafts`.
9. **If no configured policy has `permits`, the default policy answers it.** Nothing becomes open because a plugin left it out.
10. **The default policy reads token scopes from `actor.claims.scope`** (`read`, `draft`, `write`) and type limits from `actor.claims.types`. An unknown scope grants nothing. An anonymous actor holds `documents.read` only, so it cannot fetch the schema manifest.
11. **You cannot write what you cannot read.** Every write first checks the read rule for the document in the working perspective and reports a hidden document as `not_found`. Without this, a patch result or a conflict error could return content the read rule hides.
12. **Every operation that touches drafts needs `documents.readDrafts` on a store with drafts**: all the writes, `documents.validate` with a patch, and history. This is what makes "no draft through any operation" hold by construction instead of case by case. A test walks every registered operation.
13. **On a store without drafts the draft permission is not asked for.** Nothing there is unpublished, and the draft perspective returns the published rows.
14. **`schema.get` leaves out types the actor's read rule hides.**
15. **A read rule that is a filter is answered by the query engine** for lookups by id, so it means the same there as in a query.

### Lifecycle

16. **Writes run complete validation once and split the result.** Structural issues block. On a store with drafts the complete issues are returned as `issues`, with `incomplete: true`, so the Studio and agents see what is left before publishing after every save.
17. **`_incomplete` counts everything publish would check**, including unpublished reference targets and uniqueness.
18. **Uniqueness is checked through the query engine** when the field and its scope are plain scalars, so it uses the store's query or the in-memory index. Other cases read every published document of the type.
19. **Field defaults are applied on create, and to each item a patch inserts**: a block of a union list, an object in a list, or a custom block in rich text, whether it arrives as Portable Text or as Markdown. They apply at any depth inside values that are present. A default on a localised field is written for the default locale. A `set` never fills in defaults, so replacing an item or a whole list writes exactly what was sent. History records the inserted item with its defaults. Sending the same insert again counts as done while the item still equals what the insert made. When an item with that `_key` is already in the list, the fields the defaults would fill are taken from it and not computed again, so a default written as a function (a timestamp, say) does not turn a resend into a `conflict` (decision review, section 8). A resend that differs in a field the writer gave is still a `conflict`.
20. **`documents.create` takes the fields under `document`** and rejects any key starting with `_`. The id and locale are separate inputs. The locale defaults to the default locale.
21. **Incoming datetimes are converted to the stored UTC form** on create and patch.
22. **Asset documents cannot be made with `documents.create`.**
23. **A singleton's ids are reserved**: no other type may create a document with one.
24. **A plain singleton cannot be deleted. One language version of a localised singleton can.** A never-published singleton draft can be discarded.
25. **A new translation is named after the translation key**, which is the first version's id, so translating `hello-de` into French gives `hello-fr`, not `hello-de-fr`.
26. **A patch is applied again, up to four times, when another write lands between its read and its write.** The merge rules then decide, as they would for any stale `ifRev`.
27. **A patch that changes nothing writes nothing** and starts no draft.
28. **Publishing stamps `_updatedAt` and `_updatedBy` with the time and actor of the publish.**
29. **Publishing a document with no draft succeeds and reports the current revision**, so a repeated publish is harmless. The same goes for unpublishing with no published copy and discarding with no draft.
30. **A failed publish reports every issue of every document** in `details.issues`, each with its document `id`, and the unpublished documents to add in `details.publishWith`.
31. **Unpublished assets are published with the documents that use them** and appear in the result.
32. **`ifRev` names the copy the operation changes**: the draft for publish and discard, the published copy for unpublish, and what the draft perspective shows for patch and delete.
33. **Deleting is also refused while a draft references the document**, not only a published copy. The target disappears altogether, and the referring draft could not be saved again. Unpublishing checks published copies only, as the spec says. The same check applies to discarding a draft that was never published.
34. **Referrers are found through the query engine's reference edges** (`engine.referencing`), so a delete, unpublish or discard looks only at the documents that point at the target. The schema still decides which of those references are weak. A store that offers neither `watch` nor a `version` token cannot keep the index current for writes made outside this process, and for such a store every document is read, as before.
35. **`documents.patchMany` without transactions applies each patch on its own** and returns `ok` or an `error` per document. With transactions any failure fails the call.
36. **`documents.restore` can bring back a deleted document**, for an actor whose read rule allows the whole type.
37. **Discarding a draft emits `document.updated`**, or `document.deleted` when no copy remains.

### Assets

38. **Without an asset store, the `assets.` operations are not registered**, so no tool list shows them, and calling one is `unsupported` with a message that says so.
39. **Core takes the file as `body` or `base64` only.** Reading a `filePath` (local MCP) and downloading a `url` (spec section 07) are left to the surfaces, which know whether they run locally and which addresses are public. They turn either into a `body`.
40. **The whole file is read into memory before it is stored**, because the key depends on the hash of all of it and web crypto has no streaming digest. `uploads.maxSize` bounds this, 25 MB by default (the figure section 06 gives for the GitHub asset store; it was 100 MB until review 2.10, which is enough for a few concurrent `draft`-token uploads to take down a small server), and a stream is cancelled as soon as it passes the limit. `base64` is limited to 256 KB (`uploads.maxBase64`) as section 07 says.
41. **The content hash is `sha256:` plus the hex digest.**
42. **A repeated upload of the same file returns the existing asset with `existing: true`** and writes nothing, so it is a no-op as section 03 says. "Same file" means the same key: the same content and the same extension. Fields passed with the repeat are ignored. An asset the caller's read rule hides is not returned this way; a new asset document is made instead. Passing an `id` always makes a new asset document.
43. **`mimeType` is taken from the input, then from a `data:` URL, then from the extension**, and is `application/octet-stream` otherwise. Core does not sniff file contents.
44. **The stored `filename` drops any folders in front of it**, such as `C:\photos\` from older browsers.
45. **`fields` may set `alt`, `width`, `height`, `lqip` and the schema's `assetFields`.** `filename`, `mimeType`, `size` and `hash` are computed and cannot be set.
46. **The file is put before the document is written**, as section 09 says. If the document write fails, the file stays in the asset store unreferenced, and a later upload of it reuses it.
47. **`assets.upload` needs `documents.readDrafts` on a store with drafts**, like every other write (decision 12), because its result is a draft. The default policy grants `assets.upload` to `draft` and `write` tokens.
48. **`assets.get` needs `documents.read`**, as `documents.get` does, defaults to the published perspective, and returns `{ asset: null, url: null }` for an id that is missing, hidden or not an asset.
49. **`assets.get` with `content: 'base64'` refuses files over `uploads.maxBase64`.** `content: 'stream'` has no limit and is for in-process callers, such as the server's `GET /v1/assets/:id`.
50. **A field's `accept` list is not checked at upload**, because an upload does not know which field it is for. Checking it when a document references the asset is left to validation. **`accept` is not a security check**: it tests the `mimeType` the uploader declared, which core does not verify against the bytes. Do not rely on `accept: 'image/*'` to keep other files out. What a store will hold is the store's rule, such as `assets-fs`'s list of kinds.
51. **An asset store with the `staging` capability keeps unpublished files private, and core moves them**. `documents.publish` calls the store's `publish` for every asset it publishes for the first time, before the documents are written, and calls `unpublish` on each if the write then fails. `documents.unpublish` and `documents.delete` of a published asset call `unpublish` after the write. A store without drafts publishes the file at upload. A file that another published asset also uses (the same content uploaded under a second `id`) is left public.
52. **The URL of an unpublished file on such a store is the server's route**, `assetRoute` plus the asset's id, such as `/v1/assets/<id>`. The same goes for every file under `publicRead: false` when the store cannot sign URLs. `assets.upload`, `assets.get` and asset fields in queries all give it. The server sets `assetRoute` when it creates the host (`HostOptions.assetRoute`, `CoreConfig.assetRoute`). Without it, as for an in-process client with no server, the store's own URL is given, and it does not serve an unpublished file. In queries, an asset read as a draft copy counts as unpublished.
53. **`uploads.allowPrivateUrls`, default false, is where a project lets upload by URL reach private addresses**. Core does not download, but the server and MCP read this one setting, so the rule is the same on both and on a local host as on a hosted one.
54. **`documents.get`, `patch`, `patchMany`, `restore` and `createTranslation` take an optional `type`**, the type the caller expects. A document of another type is refused with a `validation` error at `type`, whose details name the expected and actual type, and nothing is written; `get` refuses too rather than returning `null`, so a wrong type is not mistaken for a missing document. The typed client sends it, so a typed write cannot land on a document of another type.

### Added in M2

55. **`actors.resolve` gives names and avatars for actor ids**, up to 100 at a time, so the Studio can show who made each revision without leaving the operation registry. Its permission is `actors.read`, which `draft` and `write` tokens hold and `read` tokens and anonymous callers do not: the names of a team's editors are not public. It returns `id`, `name` and `avatarUrl` only, in the order asked, and leaves out ids nobody knows. The answers come from the plugin host (`resolveActors` in `createCore`), so a core made without a host knows nobody. `actors` is now a prefix core keeps.
56. **`system.check` is `vandra check` as an operation**. `checkStore({ schema, store, assets })` is exported for the CLI to share. It reads every document and applies no read rules, so it has its own permission, `system.check`, which only people and `write` tokens hold under the default policy, and it needs `documents.readDrafts`. It reports and never repairs: the CLI's `--fix` stays in the CLI. A store may offer `check()` for problems with its own folders or tables, now an optional method of `DocumentStore`.
57. **A direct upload is two operations, and the client hashes the file first.** `assets.requestUpload` takes `filename`, `size` and `hash` (`sha256:` and 64 hex digits), because the asset store's key is the content hash. It answers with the existing asset when the file is already one, and otherwise with the request to send the file with: `url`, `method` and `headers`. `assets.completeUpload` takes the same values plus `id` and `fields`, checks the file is there, and creates the document as `assets.upload` does. Both are registered only when the asset store declares `signedUpload`.
58. **Core does not read a directly uploaded file back.** It checks the file exists, and its size when the store has `stat`. Whether the bytes match the announced hash is the asset store's to enforce in the signed request, which is why `signedUploadUrl` is given the hash and the size. A store that cannot bind them lets someone who may upload store a file under the wrong key. That person could already upload any file, so what they gain is a later upload of the real file being taken for theirs.
59. **`signedUploadUrl` returns `{ url, method, headers, expiresAt? }`, not a bare URL**, since a browser needs the method and the headers the signature covers. No store implemented the old form.
60. **`documents.preview` returns `{ url, token?, expiresAt? }`.** The URL comes from `preview.urls[type](document)` in the config, resolved against `preview.origin`, with the token in the `vandra-preview` query parameter. It must be a path from the site's root or an http(s) address. A function that returns nothing means the document has no page yet, which is a `validation` error that says so. The caller needs `documents.preview` (people, `draft` and `write` tokens) and `documents.readDrafts`, and must be able to read the document.
61. **A preview token shows what publishing that one document would show**, or, made `with` others, what publishing them all together would show. Its actor reads those documents' drafts, the drafts of assets they use and that have never been published (publishing takes them along), and every other document as published. The others are checked readable by whoever asks for the link, at most 50, and travel in the signed token, so a release previews with one link. Another editor's unpublished page, or their unfinished change to a referenced author, is not visible, in queries, by id or through references. A document with no published copy other than those is absent. The engine does this with `draftIds`, and such a query is answered by core's engine and not handed to a store's own `query`.
62. **A preview actor only reads.** Its id is `preview:<document id>` and its claims hold `preview`, `issuer` and the issuer's `types` limit if it had one. Core refuses it every operation but `documents.query`, `documents.get`, `assets.get`, `schema.get`, `system.info` and `system.capabilities`, before any access policy is asked. The policies then apply as to any actor, so a policy that grants by role has to say what a preview actor may read.
63. **Preview tokens are signed, not stored**, with `preview.secret` (HMAC-SHA256, at least 32 characters, a list rotates it). They last an hour unless `preview.maxAge` says otherwise and cannot be taken back one at a time: changing the secret ends them all. A hosted server refuses to start with `preview` and no secret. A local one hands out the URL with no token, since its dev site reads drafts as the local user.
64. **The token travels as `Authorization: Bearer vpt_...`, or in `?vandra-preview=` on a `GET`.** The second is for images: the URL core gives a preview actor for an unpublished file is the server's asset route with the token attached, because a browser loading an image sends no header. The plugin host recognises both before any auth plugin runs.
65. **`documents.usedBy` answers "what points at this?" from the reference edges, not from the schema.** It returns `{ items: { _id, _type, _status?, _locale?, title? }[], more }` for every document that holds the id anywhere inside it: reference and asset fields, lists, objects, blocks and rich text, weak references included. `$referencedBy` in a query only follows one named field. The default perspective is `draft`, which needs `documents.readDrafts` and reports each holder's `_status`. `published` needs only `documents.read`. Holders the caller cannot read are left out, and a target the caller cannot read is `not_found`. `title` is picked as the Studio picks it: the field `studio.title` names, else a string field called title, name, label, heading or filename, else the first string field.
66. **`claims.types` holds whatever access policies are configured.** The limit is part of the credential, so `combineAccess` applies it to every read and write before asking any policy. An access plugin that says nothing about types cannot widen a token. The default policy still states it, which changes nothing.

### Added in M3

67. **`committed` hooks get one `CommittedEvent` per changed document, after the store committed the write.** An event is the `DocumentEvent` plus `before` and `after`, each `{ draft, published }`, the document's two copies before the call and as the call left them (`draft` is always `null` on a store without drafts). The call resolves only after every `committed` hook has returned, so a hook that writes the event to an outbox or a queue has done so before the caller hears back; that is what makes the hook durable, and retrying delivery is the hook's business. A hook that throws goes to `onHookError` and the write stands. Committed changes are reported also when the operation fails after writing, with the type worked out from the copies (`created`, `updated` or `deleted`). Core reads the copies before writing only when some `committed` hook applies to the operation, so it costs nothing otherwise. Each nested `ctx.call` reports its own writes. A third argument, `{ index, total }`, says which of the call's changes this is, so a hook can gather them into one piece of work, as the webhooks plugin does for deploy hooks. `after` hooks are unchanged and run after the `committed` ones.
68. **`system.permissions` answers "what may I do?"** with the permissions the caller holds (out of every one the registered operations use), the operations it can run, for each type whether it reads `all`, `some` (a filter applies) or `none` of the published documents and of the drafts, and its roles. Given an `id`, it also answers for each document operation registered here (`patch`, `publish`, `unpublish`, `discardDraft`, `delete`, `restore`, and `createTranslation` for a type localised per document) whether the permission, `documents.readDrafts` and the write rule would allow it on the document's current copies. These are hints for drawing the Studio: every operation still checks when it runs. Like `system.info` it needs no permission, and a document the caller cannot read is `not_found`.
69. **An actor's roles are `claims.roles`, a list of names, plus `claims.role`, one name** (`actorRoles(actor)`, `ROLES_CLAIM`). Auth plugins put them there and role plugins read them from there.
70. **`core.permissions()` lists every permission with the operations that need it** (`listPermissions(registry)`), with `documents.read`, `documents.readDrafts` and `system.info` always present and, on `documents.readDrafts`, the operations that need it whenever they can return drafts. A role plugin checks its grants against it, so a misspelt permission fails at startup.
71. **`documents.translations` reports a document's translation status for every locale of the schema**, given any language version. For a type localised per document it lists each version's id, `updatedAt`, `status` (`draft` while it has unpublished changes, in the draft perspective) and `stale`. A missing language is `{ locale, exists: false }`. For localised fields it lists `missingFields`, the top-level localised fields still empty in that locale. The default perspective is `draft`, which needs `documents.readDrafts`; versions the caller cannot read are left out.
72. **A translation is stale when the source locale's version changed after it did**: the default locale's `_updatedAt` is later than the version's own. This needs no stored marker, survives export and import, and is cleared by any later edit of the translation. A workflow that wants "translated from revision X" stores that in a field of its own.
73. **`OperationContext.operations` is the registry**, so an operation (or a plugin's) can list what is registered.

### Added after the core review

74. **An asset's `filename`, `mimeType`, `size` and `hash` are set by an upload and by nothing else.** `documents.patch`, `patchMany` and `validate` refuse a change to them, and `documents.restore` keeps the ones the asset has now. The hash names the file in the asset store, so a patched hash would point the document at another file's bytes.
75. **Core answers the read rule for a preview link itself.** The link reads the draft it was made for, with that draft's new assets, and beyond those what the policies let the anonymous actor read: the policies are asked about `ANONYMOUS_ACTOR`, never about the link. A policy therefore cannot get this wrong, and on a private site the link reads nothing published. A type limit the link inherited still holds. Under the default policy a link holds `documents.read` and `documents.readDrafts` and no more, so not `schema.get`, and `system.info` leaves out the plugin list for it as for an anonymous caller.
76. **`system.check` reports only what the caller may read.** The check itself reads the whole store, and the operation then drops every problem and every waiting draft that belongs to a document outside the caller's read rule. Totals and problems of the store itself stay. `checkStore`, which the CLI calls, is unfiltered.
77. **Unpublish, discard and delete take `dryRun`**, like every other write to a document. The dry run makes each check the real call makes, the reference check included, so a delete's dry run fails with the list of what still refers to the document. An upload has no dry run.
78. **The default link annotation checks its address by scheme** (`linkHref()`): a scheme must be `http`, `https`, `mailto` or `tel`, and an address with none passes. It is a custom validator, so it runs at the complete level and blocks publishing, not saving.
