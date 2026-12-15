# Vandra

A free, open source, TypeScript-native headless CMS. The editing UI, the content API and the data store are separate layers joined by connectors, and content is queried the same way wherever it is stored.

This repository is at the end of milestone M3, the ecosystem: the Studio on its own design system with plugin views, tools and slot overrides, roles, OpenID Connect sign-in, webhooks, GraphQL, translations, migrations and typegen, all built on a plugin API that is now frozen (each package's `api.md` records it). Content can live in local files, SQLite or Postgres, and is edited in the Studio or by a coding agent over MCP. Nothing is published to npm yet. [TESTING.md](TESTING.md) walks through trying it on your own machine, locally and as a hosted server, and lists every automated suite.

## Layout

```
packages/
  core/              @vandra/core: schema, types, queries, operations, validation, plugins, Markdown rich text
  store-fs/          @vandra/store-fs: JSON files on disk, with local drafts and history
  store-memory/      @vandra/store-memory: the reference document store
  store-sqlite/      @vandra/store-sqlite: one SQLite file, with queries, history and search in the database
  store-postgres/    @vandra/store-postgres: Postgres, the same, for several server instances
  store-sql/         the implementation the two SQL stores share (internal)
  assets-fs/         @vandra/assets-fs: uploads in a local folder, staged until published
  assets-s3/         @vandra/assets-s3: uploads in an S3-compatible bucket, direct and signed
  auth-token/        @vandra/auth-token: API and agent tokens, hashed, with action and type scopes
  auth-github/       @vandra/auth-github: sign in with GitHub
  access-roles/      @vandra/access-roles: named roles with per-type and per-operation rules
  webhooks/          @vandra/webhooks: signed HTTP callbacks on document events, with retries
  auth-oidc/         @vandra/auth-oidc: sign in with any OpenID Connect provider
  fields/            @vandra/fields: common field types, slug, colour, URL and an SEO group, with their Studio inputs
  graphql/           @vandra/graphql: an optional, read-only GraphQL surface generated from the schema
  server/            @vandra/server: the HTTP API
  client/            @vandra/client: the typed client, over HTTP or in-process
  mcp/               @vandra/mcp: the MCP server for coding agents
  studio/            @vandra/studio: the editing UI
  ui/                @vandra/ui: the Studio's design system, tokens and accessible primitives
  i18n/              @vandra/i18n: the Studio translation workflow, status per locale and side-by-side editing
  vandra/            vandra: the package projects install, and the vandra command line
  create-vandra/     create-vandra: npm create vandra, with Next.js, Astro and content-only starters
  connector-testkit/ @vandra/connector-testkit: conformance tests for stores
benchmarks/
  type-perf/      type-check cost of 20, 100 and 200 type schemas, run in CI
  store-fs/       queries, index memory and start-up on a 10,000-document content folder
examples/         the starters as create-vandra writes them, built in pnpm check, and
                  hosted/, one project run in modes A, C and D with the M3 plugins on
e2e/              the end-to-end suite: examples/hosted in every mode, the M3 plugins
                  against a fake OpenID Connect provider, export/import parity
docs/             the documentation site, itself a Vandra project, with the guides and the community directory
rfcs/             proposals for changes to core interfaces
prototypes/       the M0 Portable Text spike and its findings, which the Studio and core cite
scripts/          the API report behind pnpm api
```

## Working on it

Node 22.13 or later (`.nvmrc` says 24, and the repository's own tools want 24) and pnpm.

```bash
pnpm install
pnpm check          # lint, the API reports, type check, test, build, then the type benchmark
pnpm api:update     # rewrite packages/*/api.md after a deliberate change to the plugin API
pnpm bench:types    # the type-performance benchmark on its own
pnpm bench:store    # the file store benchmark
```

- TypeScript in strict mode, ESM only, relative imports with `.js` extensions.
- Workspace packages resolve to each other's sources through the `@vandra/source` export condition, so tests and type checks never need a build first.
- Runtime tests are `test/**/*.test.ts` (Vitest). Type-level tests are `test/**/*.test-d.ts`, checked by `pnpm typecheck`. A wrong query must fail to compile, and each such case is pinned with `@ts-expect-error`.
- `pnpm format` applies Biome's formatting and safe fixes.
- The browser checks (`pnpm --filter @vandra/studio e2e`, `e2e:a11y`, `e2e:bundle`, `e2e:plugins`, `e2e:hosted`, and `pnpm --filter @vandra/i18n e2e`) are not part of `pnpm check`. They need `pnpm build` first and start their own servers. See [TESTING.md](TESTING.md#the-automated-suites).
- CI (`.github/workflows/ci.yml`) runs `pnpm check`, the end-to-end suite and the Postgres store on a real Postgres server, and a linked project built from each starter.

## Licence

MIT. See `LICENSE`.
