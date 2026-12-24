# vandra

The package most projects install: the `vandra` command line (spec section 11), and re-exports of `defineConfig`, `defineSchema`, `defineType`, `f`, `definePlugin`, `sessionCookie` (for auth plugin authors) and the other entry points from `@vandracms/core`.

```sh
vandra dev                 # API, MCP at /mcp, and the Studio when installed, on http://127.0.0.1:4321
vandra start               # the hosted server on 0.0.0.0:$PORT, behind the config's auth plugins
vandra check               # validate the schema and every document; exit 1 on errors
vandra check --fix         # also make public the files of published assets left in staging
vandra publish hello-world # publish named drafts
vandra publish --all       # publish every draft that passes validation
vandra token create --name "Build server" --scope read   # make an API token, printed once
vandra token list          # the tokens, revoked ones included; vandra token revoke <id> stops one
vandra mcp                 # MCP over stdio, for a coding agent
vandra export ./backup     # write every document and asset to a folder
vandra import ./backup     # load that folder into the configured store
vandra migrate --dry-run   # print what the pending migrations in migrations/ would change
vandra migrate             # run them; --status lists what has run
vandra typegen             # write vandra.types.d.ts from the schema; --check for CI
```

Every command reads `vandra.config.ts` from the working directory, or the file passed with `--config`. `vandra --help` lists the options.

| Command   | Built on                                                                            |
| --------- | ----------------------------------------------------------------------------------- |
| `dev`     | `serve()` from `@vandracms/server`, local mode, plus the Studio hook below          |
| `start`   | `serve()`, hosted mode, with `createMcpHandler` at `/mcp` and the Studio hook       |
| `check`   | core's `checkStore`, the same check `system.check` runs, plus `--fix`               |
| `publish` | the `documents.publish` operation                                                   |
| `token`   | the `authToken.create`, `.list` and `.revoke` operations of `@vandracms/auth-token` |
| `mcp`     | `serveStdio()` from `@vandracms/mcp`                                                |
| `export`  | `store.list` and `assets.get`                                                       |
| `import`  | `store.write` and `assets.put`                                                      |
| `migrate` | core's `runMigrations` and `migrationStatus`                                        |
| `typegen` | the schema manifest, `schema.toJSON()`                                              |

The same commands can be run from code through `vandra/cli`: `main(argv, options)` returns the exit code, and `runCheck`, `runPublish`, `runExport`, `runImport`, `runMigrateCommand`, `generateTypes`, `startDev` and `startHosted` return results without printing.

Exit codes: `0` done, `1` problems found (`check`, a migration that cannot run, `typegen --check` on a stale file) or the command failed, `2` a mistake in how it was called.

## The Studio hook

The Studio is still being built, and nothing depends on `@vandracms/studio` (spec section 11), so `vandra dev` looks for it in the project instead. When `@vandracms/studio/serve` resolves from the project folder, `vandra dev` loads it and calls:

```ts
export function createStudioServer(options: {
  basePath: '/studio' // requests under it go to the Studio first
  apiBasePath: '/' // the API's routes are under /v1/ on the same origin
  projectDir: string
  studioConfig?: string // the absolute path of vandra.studio.ts, when the project has one
  watch?: boolean // vandra dev: build again on every change and reload open pages
}): StudioMount | Promise<StudioMount>

interface StudioMount {
  handle(request: Request): Promise<Response | null> // null passes the request on to the API
  close?(): Promise<void>
}
```

`vandra build` loads `@vandracms/studio/build` the same way and calls `buildStudio({ projectDir, studioConfig, outDir })`.

`/` redirects to `/studio/` when the Studio is mounted, and shows a short page saying how to add it when it is not. The types are exported from `vandra/cli` as `StudioModule`, `StudioMount` and `StudioServeOptions`. The hook rides on a `wrap` option added to `serve()` in `@vandracms/server`.

## The archive

`vandra export <dir>` writes a plain folder:

```
backup/
  vandra-export.json        # format, version, counts, asset keys, published revisions
  content/<type>/<id>.json  # published copies
  drafts/<type>/<id>.json   # draft copies
  assets/<key>              # asset files, named by asset store key
```

Documents are written with sorted keys and two-space indents, as the file store writes them, so `content/` can be copied straight into a file store project.

An archive holds every document of every type, plugin types included: API token hashes (`authToken.token`), the names and emails of people who signed in (`authGithub.account`), scheduled entries and releases. Treat it as you would the database. Two plugin types are left out unless asked, since they are not content: comment threads (`--comments`) and webhook deliveries (`--deliveries`), which another server with the same plugin would otherwise send again.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md) and [section 11](../../spec/11-packages-and-repository.md). Where the two differ, the specification is right and this list has a bug.

### Loading the project

1. **The config is found in the working directory only**, under `vandra.config.ts`, `.mts`, `.js` or `.mjs` in that order, or wherever `--config` points. No search up the folder tree, so a command run in the wrong folder says so instead of quietly using a parent project.
2. **The working directory moves to the config's folder before the config is loaded**, so `fsStore({ dir: './content' })` means the same folder wherever the command was started.
3. **On Node the config is loaded with jiti** (2.7.0, pinned exact, the package's only dependency outside the workspace). Node's own type stripping refuses extensionless imports such as `import { schema } from './schema'`, which the spec's examples use, and is not on by default in Node 22.13, the oldest Node the packages support. Bun and Deno import the file themselves.
4. **A default export that is a plain `{ schema, store }` object is accepted** and run through `defineConfig`, as `createHost` does.
5. **The local actor is `local:<slug of git user.name>`**, with git's `user.name` as its name, such as `local:ada-lovelace`. Without git or a name it is core's `local`. `VANDRA_USER` overrides git, for CI and tests. The email is never used, so it never lands in `_updatedBy` in committed files.

### `vandra dev`

6. **The Studio is served at `/studio/`**, beside the API at `/v1/`, auth routes at `/auth/` and asset files at the asset store's path, on one origin.
7. **When port 4321 is taken, the next free one up to 4340 is used** and printed. A port given with `--port` is used or the command fails, since a script that names a port expects that port.
8. **The draft count is printed at start and again whenever it changes**, from any process, while the store can watch. The spec asks `vandra dev` to report waiting drafts.
9. **Studio requests pass the API's `Host` check only when they fall through to the API.** The Studio's own files are static, and the API it calls is guarded as before.

### `vandra check`

10. **`vandra check` runs core's `checkStore`**, the function behind the `system.check` operation, against the store directly, so the CLI, a hosted Studio and an agent report the same problems in the same words. Only `--fix` and its hint are the CLI's own (decision 12).
11. **Published copies are validated at the `complete` level**, the level publishing checks, and every issue is an error. Drafts are validated too, but their issues are warnings, and only the structural ones are listed, since drafts are local working copies that are never deployed. A draft that would fail a publish is counted as "not yet valid enough to publish".
12. **Issues are grouped as drift, dangling references (`reference_missing`) and references to unpublished documents (`reference_unpublished`)**, after the store's own problems, such as an id used under two types. When the store cannot list at all, its error is reported once and the documents are not checked. Asset files are checked against the asset documents: a published asset whose file is missing is an error, a draft one a warning, and a file no asset document points at a warning, found when the asset store has the optional `keys()` (`@vandracms/assets-fs` does; hidden files, which are uploads in progress, are skipped). The unused-file check runs only when every document could be listed, so a store error never makes every file look unused. A published asset whose file the asset store still keeps in staging is an error too (`unpublished_asset_file`, decision review 5.2's gap), found when the store has the optional `isPublished()`; `--fix` calls the store's `publish` for each one and lists them under "Fixed". It is the only thing `--fix` changes, since moving a file that a published document already points at is always safe and repeatable.
13. **`--json` prints the whole report** (`ok`, counts, `errors`, `warnings`, `drafts`) for CI and agents.

### `vandra publish`

14. **Named documents are published in one `documents.publish` call**, all or nothing, as the operation does.
15. **`--all` publishes the largest set that passes, in one call.** A dry run of every draft names the drafts that block it; those are set aside with the reason and the rest tried again, until a dry run passes. Drafts that reference each other are therefore still published together. Drafts set aside are listed and the exit code is still 0, since `--all` promises only the drafts that pass; `vandra check` is the gate.
16. **`--force` and `--dry-run` are passed through** to the operation. Without `--force`, a draft whose published copy changed after it was started is left as a draft with that reason.

### `vandra mcp`

17. **The command writes only to stderr**, one line once it is ready, since stdout is the protocol.
18. **It stops when stdin ends and every call in flight has answered**, which the SDK's stdio transport does not notice by itself.

**Schema edits are picked up without a restart.** (This is decision 29. It was added after the others and is numbered out of order so that the numbers after it did not move.) The command watches the project folder for code files (`.ts`, `.mts`, `.js` and the like, not `.json`, and not under `node_modules`, `.git`, `.vandra` or build folders). The first request after a change loads the config again and swaps in a new host, then tells the agent the tool list changed, so the types in the tool descriptions follow. A config that no longer loads makes every request fail with `invalid_schema` and the load error until the files change again, rather than answering from the old schema. The replaced host stays open 30 seconds for calls already running on it. A schema imported from outside the project folder is not watched.

### `vandra export` and `vandra import`

19. **The archive is a folder, not a zip or tar file.** It needs no dependency, can be diffed, and any archiver can pack it.
20. **Both read and write the stores directly, not through operations.** Operations stamp `_updatedAt`, `_updatedBy` and revisions and validate as they write, and an archive must come back exactly as it left, including documents that no longer fit the schema. The spec's "every command is a thin wrapper over operations" therefore does not hold for these two. A `system.export` operation would be the way to offer them over HTTP and MCP.
21. **`_rev` is left out of the archive.** The new store assigns its own. The manifest keeps each published copy's old revision, and a draft whose `_baseRev` named the published copy that was exported gets the new copy's revision on import, so it publishes without `--force` as it would have before. A draft whose base was already stale keeps it, so publishing still asks for a review.
22. **`export --force` replaces only an earlier export**: a folder that holds a `vandra-export.json` of the right format. Any other folder that is not empty is refused whatever the flags, and so is a folder that holds the project, so the command cannot delete the content folder or the project. Export writes into a temporary folder beside it that is moved into place at the end, so a failed export never leaves half an archive over a good one.
23. **`import` refuses to touch a store that already holds any of the archive's ids unless `--overwrite`**, which replaces those copies and leaves every other document alone. It never deletes.
24. **Asset files are imported before documents**, so no asset document exists without its file. An archive with asset files and a config without an asset store is refused before anything is written. On an asset store that keeps new files private until they are published (capability `staging`, such as `assets-fs`, `assets-s3` and the Vercel Blob store), the files of the archive's published asset documents are published as they are put, as core does when an asset is published; files that only drafts use stay private.
25. **Drafts imported into a store without drafts are left out with a warning**, not published, since publishing would skip validation.
26. **Import does not validate.** It copies what was exported; `vandra check` afterwards reports anything that no longer fits. That includes `.unique()`: an archive that holds one value on two documents is imported as it is, on the SQL stores too, whose own check inside a write needs the schema that only core hands them. A migration is different: `vandra migrate` checks each copy it changes, unique values included, before it writes.
27. **Writes are sent in batches of 200 mutations.** A store with transactions applies each batch whole, not the whole import, and a failure part way says how far it got and that `--overwrite` finishes it.
28. **Names in an archive must look like ids, type names and asset keys** (letters, digits, `.`, `_` and `-`, not starting with a dot), so an archive cannot write outside the store's folders.

### `vandra start`

30. **`vandra start` is the hosted server**, the command a container or a platform runs for modes B and C. It creates the host in `hosted` mode, so core refuses to start it without an auth plugin unless the config sets `auth: 'none'` (spec section 08), and there is no local user. It serves the API, the OpenAPI document at `/v1/openapi.json`, MCP over streamable HTTP at `/mcp` and the Studio at `/studio/` when it is installed, on one origin. `/` redirects to the Studio when there is one.
31. **It binds to `0.0.0.0` and port 4321 by default, and reads `PORT` and `HOST`**, which is what most hosts set. `--port` and `--host` win over them. A port in use is an error, not a reason to try the next one.
32. **Behind a proxy that ends TLS, pass `--url https://cms.example.com` or set `VANDRA_PUBLIC_URL`.** Requests are then read as addressed to that origin, so the Studio's same-origin requests pass the `Origin` rule (`@vandracms/server`, `publicUrl`). Without it, requests are read as `http://` with their own `Host`, which suits a server reached directly.
33. **It prints, at start, whether published content is public** (spec section 10), the login methods, or a warning when `auth: 'none'` makes every request anonymous.
34. **`vandra start` builds the Studio from `vandra.studio.ts` once, before it listens**, and serves that build. A build that fails does not stop the server: the Studio's page shows the error.
35. **`vandra dev` serves MCP at `/mcp` too**, beside `vandra mcp` over stdio, through the same `createMcpHandler`. On a local host a request with no credentials runs as the local user wrapped as an agent, and `@vandracms/mcp` applies the `Host` and `Origin` checks.

### `vandra migrate`

The rules for what a migration may change, how it is checked and how it is recorded are core's (`packages/core/src/migrations/README.md`). These are the CLI's.

36. **Migrations are the files in `migrations/` beside the config**, `.ts`, `.mts`, `.js` or `.mjs`, run in file-name order (plain code-point order, so date prefixes such as `2026-12-20-split-name.ts` sort as written). Files starting with `.` or `_`, `.d.ts` files and `*.test.*` and `*.spec.*` files are skipped, so helpers and tests can live beside them. There is no option for another folder.
37. **Each file's default export must be made with `defineMigration`.** A file that cannot be loaded or exports something else stops the command before anything runs, with exit code 2. Files are loaded the way the config is, through jiti on Node.
38. **`--dry-run` prints, for each copy it would change, the fields that change** as `- path: before` and `+ path: after` lines, objects compared field by field and arrays as a whole, with long values cut at 120 characters. System fields are left out, since every changed copy gets a new `_updatedAt`.
39. **A migration that cannot run lists each copy and its issues on stderr and the command exits 1**, after the migrations before it have been applied. The ones after it are listed as not tried.
40. **The run is recorded as `system:migrate`**, core's default, not as the local user, so `_updatedBy` names the migration rather than whoever ran it. The commit says who.
41. **`--status` lists each migration as `applied` with its record or `pending`**, and `--json` prints the report or the status as JSON, with each change's whole document before and after.
42. **The command writes through the store, not through a running `vandra dev`.** A file store's watcher picks the change up; with another store, restart `vandra dev` after migrating.

### `vandra typegen`

43. **The file describes documents as stored**, which is what `Doc<Schema, Name>` describes: references are `Ref<'person'>` and asset fields are the stored `AssetRef` with this use's fields. Query results that resolve assets or references are shaped by the query and are not in the file. A test (`test/typegen/equivalence.ts`) checks with `tsc` that each generated type has the same shape as `Doc` for a schema with every field kind.
44. **The file has no imports.** It declares its own `Ref`, `AssetRef`, `PortableTextBlock`, `SystemFields` and the rest, so it can be copied into a frontend that has no Vandra package installed.
45. **Each type is an interface named in PascalCase**, `blogPost` as `BlogPost` and `vandra.asset` as `VandraAsset`, plus `Documents` (name to interface), `TypeName`, `AnyDoc`, `DocInput<Name>` and `Locale`. A name the file already uses for itself, such as a type called `ref`, gets `Doc` added (`RefDoc`), as do two types that would get the same name. Descriptions become doc comments.
46. **The default file is `vandra.types.d.ts` beside the config.** `--out <file>` writes elsewhere and `--out -` prints it. The text depends only on the manifest, with no date, so `--check` can compare it byte for byte in CI and exits 1 when it differs.

### `vandra build`

47. **`vandra build` writes the Studio to `dist/studio`**, or to `--out <folder>`, with the plugins of `vandra.studio.ts` when there is one and as a copy of the prebuilt Studio when there is not.
48. **The built Studio talks to the server on its own origin** unless `--api <address>` names one, which is written into the page as `<meta name="vandra-api">`, the tag `vandra dev` and `vandra start` add when they serve it. A Studio on another origin than its server needs that server to accept it (`origins` in the config) and a login that works across origins.
49. **It needs no store**, but loads the config like every command, which is how it finds the project folder.
### `vandra migrate`, continued

50. **Before any migration, `vandra migrate` brings the store's own files up to date** when the store has an `upgrade()`. The file store's moves `_updatedAt` and `_updatedBy` out of content files written by earlier versions (store-fs decision 21). It runs even with no migrations in `migrations/`, `--dry-run` lists the files it would rewrite, `--json` lists them under `upgraded`, and a second run finds nothing to do. `--status` does not run it.

### `vandra export`, continued

51. **Webhook deliveries are left out unless `--deliveries`.** The delivery documents are the webhooks plugin's outbox. Imported into a staging server with the same plugin, pending ones are found due and sent from there to the production endpoints. Comment threads are left out because they are notes about content, not content (spec section 09), and `--comments` keeps them.
