# Vandra

A free, open source, TypeScript-native headless CMS. The editing UI, the content API and the data store are separate layers joined by connectors, and content is queried the same way wherever it is stored.

This repository is at milestone M0. Nothing is published yet.

## Layout

```
packages/
  assets-fs/      @vandra/assets-fs: asset store in a local folder
  core/           @vandra/core: schema builder, type inference, primitives, query form, store contracts
  store-memory/   @vandra/store-memory: the reference document store
  store-fs/       @vandra/store-fs: JSON files on disk, with local drafts
  vandra/         vandra: the package projects install (schema entry points for now)
benchmarks/
  type-perf/      type-check cost of 20, 100 and 200 type schemas, run in CI
  store-fs/       queries, index memory and start-up on a 10,000-document content folder
examples/         one runnable project per deployment mode and framework
docs/             the documentation site
rfcs/             proposals for changes to core interfaces
```

## Working on it

Node 22.12 or later (`.nvmrc` says 24) and pnpm.

```bash
pnpm install
pnpm check          # lint, type check, test, build, then the type benchmark
pnpm bench:types    # the type-performance benchmark on its own
pnpm bench:store    # the file store benchmark
```

- TypeScript in strict mode, ESM only, relative imports with `.js` extensions.
- Workspace packages resolve to each other's sources through the `@vandra/source` export condition, so tests and type checks never need a build first.
- Runtime tests are `test/**/*.test.ts` (Vitest). Type-level tests are `test/**/*.test-d.ts`, checked by `pnpm typecheck`. A wrong query must fail to compile, and each such case is pinned with `@ts-expect-error`.
- `pnpm format` applies Biome's formatting and safe fixes.

## Licence

MIT. See `LICENSE`.
