# Contributing to Vandra

Thanks for helping. This page covers how the repository is laid out, how to set it up, and what a change needs before it is merged.

## Ways to help

- **Report a bug** in [GitHub Issues](https://github.com/ihansson/vandra/issues), with the steps, what you expected and what happened. The output of `vandra check --json` helps for content problems.
- **Fix a bug or improve the docs** with a pull request. The docs are Vandra content in `docs/content/`, best edited in the Studio (`pnpm --filter vandra-docs studio`).
- **Write a connector.** A store, asset store, auth plugin, field type or Studio plugin can live in its own package. The docs have a guide for each, and a store should pass `@vandracms/connector-testkit`.
- **Propose a change to a core interface** as an RFC in [`rfcs/`](rfcs). The plugin API is frozen, so changes to it start there.

## Setup

Node 22.13 or later (`.nvmrc` says 24, and the repository's own tools want 24) and pnpm through Corepack.

```bash
nvm use 24
corepack enable
pnpm install
pnpm check
```

```bash
pnpm check          # lint, the API reports, type check, test, build, then the type benchmark
pnpm format         # apply Biome's formatting and safe fixes
pnpm api:update     # rewrite packages/*/api.md after a deliberate change to the plugin API
pnpm bench:types    # the type-performance benchmark on its own
pnpm bench:store    # the file store benchmark
```

The type benchmark fails `pnpm check` when a full type check goes over its budget: 1.5s for 20 types, 2s for 100 and 3s for 200, timed with both TypeScript 7 and TypeScript 5.9. The 20-type budget was raised from 1s because TypeScript 5.9 sat right at it (0.95 to 1.08s) and failed on noise. CI runs the benchmark for its timings only, since its runners are slower.

## Repository layout

```
packages/
  core/              @vandracms/core: schema, types, queries, operations, validation, plugins, Markdown rich text
  store-fs/          @vandracms/store-fs: JSON files on disk, with local drafts and history
  store-memory/      @vandracms/store-memory: the reference document store
  store-sqlite/      @vandracms/store-sqlite: one SQLite file, with queries, history and search in the database
  store-postgres/    @vandracms/store-postgres: Postgres, the same, for several server instances
  store-sql/         @vandracms/store-sql: the implementation the two SQL stores share, published for them and not for direct use
  assets-fs/         @vandracms/assets-fs: uploads in a local folder, staged until published
  assets-s3/         @vandracms/assets-s3: uploads in an S3-compatible bucket, direct and signed
  assets-vercel-blob/ @vandracms/assets-vercel-blob: uploads in Vercel Blob, direct and checked against their hash
  auth-token/        @vandracms/auth-token: API and agent tokens, hashed, with action and type scopes
  auth-github/       @vandracms/auth-github: sign in with GitHub
  auth-oidc/         @vandracms/auth-oidc: sign in with any OpenID Connect provider
  access-roles/      @vandracms/access-roles: named roles with per-type and per-operation rules
  webhooks/          @vandracms/webhooks: signed HTTP callbacks on document events, with retries
  fields/            @vandracms/fields: common field types, slug, colour, URL and an SEO group, with their Studio inputs
  graphql/           @vandracms/graphql: an optional, read-only GraphQL surface generated from the schema
  server/            @vandracms/server: the HTTP API
  client/            @vandracms/client: the typed client, over HTTP or in-process
  mcp/               @vandracms/mcp: the MCP server for coding agents
  studio/            @vandracms/studio: the editing UI
  ui/                @vandracms/ui: the Studio's design system, tokens and accessible primitives
  i18n/              @vandracms/i18n: the Studio translation workflow, status per locale and side-by-side editing
  preview/           @vandracms/preview: live preview and click to edit for the site's own pages
  schedule/          @vandracms/schedule: publish or unpublish at a set time
  vandra/            vandra: the package projects install, and the vandra command line
  create-vandra/     create-vandra: npm create vandra, with Next.js, Astro and content-only starters
  connector-testkit/ @vandracms/connector-testkit: conformance tests for stores
benchmarks/
  type-perf/         type-check cost of 20, 100 and 200 type schemas, run in CI
  store-fs/          queries, index memory and start-up on a 10,000-document content folder
examples/            the starters as create-vandra writes them, built in pnpm check, and
                     hosted/, one project run in modes A, C and D with the M3 plugins on
e2e/                 the end-to-end suite: examples/hosted in every mode, the M3 plugins
                     against a fake OpenID Connect provider, export/import parity
docs/                the documentation site, itself a Vandra project, with the guides and the community directory
spec/                the specification: what Vandra promises, section by section
rfcs/                proposals for changes to core interfaces
scripts/             the API report behind pnpm api
```

## Conventions

- TypeScript in strict mode, ESM only, relative imports with `.js` extensions.
- Workspace packages resolve to each other's sources through the `@vandracms/source` export condition, so tests and type checks never need a build first.
- Runtime tests are `test/**/*.test.ts` (Vitest). Type-level tests are `test/**/*.test-d.ts`, checked by `pnpm typecheck`. A wrong query must fail to compile, and each such case is pinned with `@ts-expect-error`.
- Formatting and lint are Biome. Run `pnpm format` before you commit.
- A change to a package's public API shows up in its `api.md`. If it is deliberate, run `pnpm api:update` and commit the result with the change.
- A change that users will notice gets a changeset (`pnpm changeset`).

## Automated suites

`pnpm check` runs the unit tests of every package and the end-to-end suite in `e2e/`: the hosted example in modes A, C and D with every M3 plugin on, a fake OpenID Connect provider and a webhook receiver, and export and import between every pair of stores. CI also runs modes C and D on a real Postgres server.

The browser checks are not part of `pnpm check`. They need `pnpm build` first and Playwright's Chromium (`npx playwright install chromium` once). Each starts its own server:

```bash
pnpm --filter @vandracms/studio e2e         # the Studio on its demo project: editing, history, conflicts
pnpm --filter @vandracms/studio e2e:a11y    # WCAG 2.2 AA with axe on every screen, every task by keyboard
pnpm --filter @vandracms/studio e2e:bundle  # the prebuilt Studio against the real server
pnpm --filter @vandracms/studio e2e:plugins # a project's vandra.studio.ts: views, tools, slot overrides, reload
pnpm --filter @vandracms/studio e2e:together # two people typing over a slow connection (after pnpm build)
pnpm --filter @vandracms/studio e2e:hosted  # sign-in, preview links and direct uploads on a hosted server
pnpm --filter @vandracms/i18n e2e           # the Translations tab and screen
```

`e2e` and `e2e:a11y` start the demo's Vite dev server on a free port. To run them against one you started yourself (`pnpm --filter @vandracms/studio dev`, on http://localhost:5175), set `STUDIO_URL=http://localhost:5175`.

## Trying a project from your checkout

Nothing is on npm yet, so make a project that links to this checkout's packages:

```bash
pnpm build
node packages/create-vandra/bin/create-vandra.js ../try-vandra --starter astro --link . --pm pnpm
```

Use `--starter next` or `--starter none` for the other starters. With `--starter next`, `--link` also sets `turbopack.root` so Turbopack can read the linked packages.

## Releases

Nothing is published yet. When it is, a release goes like this:

- A pull request that changes what a package does for its users adds a changeset (`pnpm changeset`), which says in a sentence what changed. All packages share one version until 1.0, so one changeset covers them.
- A maintainer runs the "Release" workflow by hand (`.github/workflows/release.yml`), three times. `snapshot` publishes `0.0.0-trial-<timestamp>` of every package under npm's `next` tag, which proves the sign-in to npm, provenance and the tarballs without spending a version. `version` applies the changesets and opens a pull request with the new versions and changelogs; merging it is the go-ahead. `publish`, run from `main` after that merge, publishes from CI with provenance every package whose version is not on npm yet and pushes the tags. Each run does the whole check first. The default mode, `check`, versions and packs and publishes nothing.
- There is no npm token to keep. npm trusts `release.yml` in this repository to publish each package. A new package is published by hand once, then set up with `node scripts/npm-trust.mjs <name>`.
- Every package depends on `@vandracms/core` as a peer (except `vandra` and `create-vandra`), so a project holds one copy of core. Keep it that way in a new package: core tells its own objects apart with `instanceof`.

## Pull requests

- Keep a pull request to one change, and say what it changes and how you checked it.
- `pnpm check` must pass. CI (`.github/workflows/ci.yml`) runs it, the tests again on Node 22.13 (the oldest Node the packages support), the Studio's browser and accessibility suites (when the Studio or a package it is built on changes), the end-to-end suite and the Postgres store against a real Postgres server, and a linked project built from each starter. A change to only the spec, the RFCs, marketing material, prototypes or the top-level Markdown files runs no CI.
- Sign your commits off (`git commit -s`). Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/), with no contributor licence agreement.
- Report a security problem privately, as [SECURITY.md](SECURITY.md) says, and not in a pull request or an issue.
- Studio changes should keep the accessibility suite (`e2e:a11y`) passing.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
