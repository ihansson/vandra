# 11. Packages and repository

Vandra is developed in one public monorepo, `github.com/ihansson/vandra`, as a set of small packages under the `@vandracms` scope, with one unscoped `vandra` package that most users install. The scope is `@vandracms` because `@vandra` on npm belongs to someone else; the product, the CLI and the unscoped packages are all named Vandra. Nothing is published to npm yet. The first publish is part of 1.0 ([section 12](12-roadmap.md)).

## Packages

| Package | Contents | Runs in |
| --- | --- | --- |
| `vandra` | The CLI, plus re-exports of `defineConfig`, `defineSchema`, `defineType`, `f`, `definePlugin`, `defineMigration` | Node, Bun, Deno |
| `create-vandra` | The `npm create vandra` scaffolder | Node, Bun, Deno |
| `@vandracms/core` | Schema builder, type inference, validation, operations, query engine, plugin host. Markdown rich text at `@vandracms/core/markdown`, loaded only when used | Anywhere |
| `@vandracms/client` | Typed query builder and operation client, over HTTP or in-process | Anywhere, including browsers |
| `@vandracms/server` | HTTP surface: `createHandler`, and at `@vandracms/server/node` a `serve` helper and the address-pinned URL downloader | Anywhere with `Request` and `Response`; `/node` on Node |
| `@vandracms/mcp` | MCP surface over stdio and streamable HTTP | Server runtimes |
| `@vandracms/studio` | The editing UI: a prebuilt bundle, `defineStudio`, `defineStudioPlugin`, and the build for a project's own Studio | Browsers |
| `@vandracms/preview` | Live preview and click to edit for a site, in the browser: `enablePreview`, the default morph refresh, and a Next.js adapter at `@vandracms/preview/next` | Browsers |
| `@vandracms/ui` | The Studio's design system: tokens, themes and accessible React primitives, for the Studio and for Studio plugins | Browsers |
| `@vandracms/store-memory`, `-fs`, `-sqlite`, `-postgres` | Document stores | By store |
| `@vandracms/assets-fs`, `-s3`, `-vercel-blob` | Asset stores | By store |
| `@vandracms/auth-token`, `-github`, `-oidc` | Reference auth plugins | Server runtimes |
| `@vandracms/access-roles`, `@vandracms/webhooks`, `@vandracms/i18n`, `@vandracms/fields`, `@vandracms/schedule`, `@vandracms/comments`, `@vandracms/images`, `@vandracms/releases` | First-party plugins | Server runtimes and Studio |
| `@vandracms/graphql` | Optional GraphQL surface generated from the manifest | Server runtimes |
| `@vandracms/connector-testkit` | Conformance tests for stores and asset stores | Test runners |

One package is published only because two others depend on it: `@vandracms/store-sql`, the shared implementation behind the SQLite and Postgres stores. It is not for direct use and promises nothing about its exports.

Dependency rules:

- `core` depends on nothing in the workspace. Surfaces, the client and connectors depend on `core`. Nothing depends on the Studio, and `@vandracms/ui` depends on neither the Studio nor core, so a plugin's Studio half can use it alone.
- A frontend that only reads content installs `@vandracms/client` and nothing else at runtime. Live preview adds `@vandracms/preview`, which a build does not load.
- A plugin with several halves exposes them as separate entry points (`/schema`, the default server entry, `/studio`). Nothing yet stops a schema or Studio entry from importing the server entry: a plugin starter with a lint rule for it is on the list for later ([section 12](12-roadmap.md)).

The package names are checked before the first npm publish, as part of 1.0.

## The CLI

| Command | Purpose |
| --- | --- |
| `vandra dev` | Start the Studio, the API and MCP at `/mcp` on localhost against the configured store |
| `vandra start` | Start the hosted server for mode C: the API, MCP at `/mcp` and the Studio on one origin, behind the config's auth plugins. Binds `0.0.0.0` and reads `PORT` and `HOST`. `--url` or `VANDRA_PUBLIC_URL` names the public address behind a proxy. Prints at start whether published content is public |
| `vandra mcp` | Start the MCP server over stdio |
| `vandra check` | Validate the schema and every document. Report drift, duplicate ids, dangling references, unpublished drafts and asset files that are missing, unused or left private. Non-zero exit on errors. `--fix` makes public the files of published assets left in staging |
| `vandra publish` | Publish named drafts, or `--all` that pass validation |
| `vandra migrate` | Run pending content migrations from `migrations/` beside the config, in file-name order. `--dry-run` prints the fields each copy would change, `--status` lists what has run. Exits 1 when a migration cannot run |
| `vandra export` / `vandra import` | Write or load a portable archive |
| `vandra build` | Build the Studio to static files, bundling any Studio plugins |
| `vandra typegen` | Emit a `.d.ts` from the schema manifest, for frontends that cannot import the schema. The file describes documents as stored, has no imports, and names each type in PascalCase. `--check` exits 1 when the file is out of date, for CI |
| `vandra token` | `create`, `list` and `revoke` API tokens when the token plugin is installed, as the local actor against the configured store. `create` prints the token once |

Every CLI command is a thin wrapper over operations, so each is also reachable over HTTP and MCP. The exceptions read and write the store directly, because they must leave documents exactly as they are: `export`, `import` and `migrate`. `vandra export --force` only ever replaces a folder that holds an earlier export.

The CLI loads the project from the working directory, with no search up the folder tree. `vandra dev` has no option to bind beyond loopback.

The server package does not depend on `@vandracms/mcp`. `/mcp` is a mount point that the CLI fills in, so an embedded server pays for MCP only when it mounts it.

## What `npm create vandra` produces

1. Asks for a project name, a frontend starter (Next.js, Astro, or none) and nothing else. It refuses a folder that already has content and does not run `git init`.
2. Writes `schema.ts` with a page type (its body allowing the Markdown blocks of [section 03](03-data-model.md)) and a site settings singleton, `vandra.config.ts` for mode A, two sample documents, an `.mcp.json` entry, and a `.gitignore` entry for `.vandra/`.
3. Installs dependencies and prints two commands: one to start the Studio and one to start the site. The site's dev server shows drafts, and its build runs `vandra check` first and never shows them.

It never asks for an account, a token or an email address.

## Repository layout

```
vandra/
  packages/          # everything in the table above
  spec/              # this specification
  examples/          # runnable projects: the mode A starters and one hosted project run in modes A, C and D
  docs/              # the documentation site, itself a Vandra project in mode A
  e2e/               # the end-to-end suite: one project in every mode, and export and import between stores
  benchmarks/        # type-performance and file store benchmarks
  rfcs/              # design proposals for changes to core interfaces
  scripts/           # the API report that `pnpm check` and CI compare with each package's api.md
```

## Tooling

| Concern | Choice |
| --- | --- |
| Language | TypeScript in strict mode, ESM only |
| Workspace | pnpm workspaces with a task runner that caches builds |
| Studio | React, bundled with Vite when Studio plugins are present |
| Rich text | The Portable Text format, with its editor and Markdown libraries behind Vandra's own interfaces, pinned exact |
| Studio primitives | Base UI under `@vandracms/ui`'s own components, so it can be replaced |
| Tests | Vitest for runtime tests, type-level tests with `expectTypeOf`, Playwright for the Studio, with axe for accessibility. One command, `pnpm check`, runs lint, the API reports, typecheck, tests, every build and the type benchmark. The Studio's browser checks are run separately |
| Type performance | A benchmark that compiles reference schemas of 20, 100 and 200 types and fails `pnpm check` over budget. CI runners are slower than a developer's machine, so CI reports its timings without failing |
| Releases | Changesets, with all `@vandracms/*` packages versioned together until 1.0 |
| Supply chain | Published from CI with npm provenance, through trusted publishing, so no npm token is stored. No install scripts in any package. Third-party code in the Studio bundle is listed with its licence texts in `THIRD-PARTY-NOTICES.md` |
| Public API | Each package with a frozen API keeps an `api.md` report of its exports. `pnpm check` fails when the code and the report differ, so every API change is a deliberate one |

## Versioning and stability

- Semantic versioning. Before 1.0, minor versions may break.
- Three interfaces carry their own explicit version number so they can evolve independently of package versions: the store interface (`apiVersion`), the JSON query form and the HTTP routes (`/v1`).
- From 1.0, a breaking change to any of those three requires an RFC and a deprecation period of one major version. So does a breaking change to anything else [section 15](15-interface-freeze.md) lists as frozen, which includes every published package's exports.
- The document JSON format is the strongest promise. Content written by any 1.x release is readable by every later release. This covers system fields, references, asset field values, localised values and Portable Text, all of which are specified in [section 03](03-data-model.md) for that reason.

## Licence and governance

- **Licence:** MIT for all code, to put no obstacle in front of adoption or commercial use. Documentation under CC BY 4.0, as `docs/LICENSE` says.
- **It stays open.** Vandra will not move to a source-available or otherwise restricted licence. This is backed by structure and not only by a promise: contributions are accepted under the Developer Certificate of Origin with no contributor licence agreement, so no single party holds the rights needed to relicense the code.
- **Neutral interfaces.** The plugin and connector interfaces are the same for everyone. If anyone later offers paid hosting, support or plugins around Vandra, they build on the public interfaces and the open source core is not held back for them.
- **Decisions:** Changes to core interfaces go through a short RFC in the repository. Everything else is ordinary pull request review.
- **Scope discipline:** A proposed core feature is first asked "can this be a plugin?" If yes, it is a plugin.
- **Directory:** The website lists community connectors and plugins found by npm keyword. Listing is automatic and is not an endorsement. The list is built from a file committed to the repository, so a docs build never needs the network and a change to the list is a reviewed commit. A connector ships a `conformance.json` with the kit's outcome for the version published, and when it says every check passed the directory shows a badge that reads "kit <version>: self-reported". The directory checks that the report fits the package and does not run the kit, since most stores need a database or an account to run. A verified badge can follow for stores the project runs itself.
- **Trademarks:** The name and logo are held by the project so that forks cannot pass themselves off as Vandra. The code remains free to fork.
- **Security:** Reports go privately through GitHub's vulnerability reporting, and `SECURITY.md` is the disclosure policy. `GOVERNANCE.md` says who decides and how. Both are written, and both are reviewed again as part of 1.0.
