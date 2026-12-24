# The Vandra docs

The documentation site, live at [docs.vandracms.dev](https://docs.vandracms.dev), itself a Vandra project in local files (mode A, spec section 11). It covers modes A, C and D, and it renders the specification from `spec/` at `/spec/`.

```sh
pnpm --filter vandra-docs studio   # edit the docs in the Studio, on http://127.0.0.1:4321
pnpm --filter vandra-docs dev      # the site, on http://localhost:3000
pnpm --filter vandra-docs build    # vandra check, then a static build in dist/
pnpm --filter vandra-docs test     # vandra check, then the guides' examples and the directory rules
pnpm --filter vandra-docs directory # refresh src/data/directory.json from npm, after pnpm build
```

An agent can edit the docs through `.mcp.json` in this folder, which runs `vandra mcp`. Ask for `richText: 'markdown'` to read and write the pages as Markdown.

| Path                          | What it is                                                             |
| ----------------------------- | ---------------------------------------------------------------------- |
| `schema.ts`                   | A `doc` type and a `settings` singleton holding the sidebar, in groups |
| `content/doc/<id>.json`       | One file per page. The id is the slug                                  |
| `src/lib/vandra.ts`           | Queries, and the HTML for the `code` and `table` blocks                |
| `examples/`                   | The code the extension guides show, typechecked and tested             |
| `src/layouts/Docs.astro`      | The frame of every page: bar, menu, "On this page", pager              |
| `src/components/Search.astro` | Search, over the index Pagefind writes after the build                 |
| `src/styles/docs.css`         | The look, with the tokens of vandracms.dev                             |
| `src/lib/spec.ts`             | The specification, read from `spec/` at the repository root            |
| `src/lib/directory.ts`        | What the community directory lists, and its badges                     |
| `src/data/directory.json`     | The directory, as last fetched from npm                                |
| `scripts/directory.ts`        | Fetches it                                                             |

To add a page, create a doc in the Studio and add it to a sidebar group in Settings. Search needs a built site: `pnpm --filter vandra-docs build`, then `pnpm --filter vandra-docs exec astro preview`.

## Hosting

The site is the Vercel project `vandra-docs`, with `docs` as its root directory and Node.js 24. `vercel.json` holds the build command, which builds the workspace packages the site needs and then the site. The project is connected to this repository: a push to `main` updates the live site, and a pull request gets a preview. To deploy by hand, use a clean copy of the commit, so that git-ignored files are never uploaded:

```sh
dir=$(mktemp -d) && git archive HEAD | tar -x -C "$dir"
npx vercel@latest deploy "$dir" --prod --project vandra-docs --scope ihanssons-projects
```

The notice at the top of every page that says Vandra is pre-release is in `src/layouts/Docs.astro`. Remove it with the first stable release.

## Design decisions

These are the settled decisions that matter inside this site. What Vandra promises to the people who use it is in the [specification](../spec/README.md), here [section 11](../spec/11-packages-and-repository.md). Where the two differ, the specification is right and this list has a bug.

1. **The site is Astro, built from the Astro starter**, with a grouped sidebar instead of a header menu. It is a workspace package (`vandra-docs`), so `pnpm check` builds it and runs `vandra check` on its content.
2. **Code samples and tables are custom rich text blocks** (`code` with `language` and `code`, `table` with rows of cells, the first row the header). Core's Markdown conversion refuses code fences and tables (rich-text decision 18), and docs need both. Table cells are plain strings; `` `code` `` in a cell is shown as code, and nothing else is formatted.
3. **The first version was written as Markdown and imported once through `vandra mcp`**, with `documents_create` and `richText: 'markdown'`, code fences and tables turned into `json:object` fences first, then `documents_publish`. That was also a trial of the M1 agent exit criterion. The Markdown was not kept: the JSON in `content/` is the source now.
4. **Doc ids are their slugs**, chosen at import, so the files are easy to find. Docs made in the Studio get generated ids, which is fine since URLs use the slug.
5. **The docs say plainly what mode A does not do** (page "Limits of local files"), such as `_updatedAt` conflicts in git merges (spec section 13). That page needs updating when a limit changes.
6. **The hosted pages (M2) were written through the API of `vandra dev`**: `documents.create` with `richText: 'markdown'` and `json:object` fences for code and tables, then `documents.publish`, as decision 3. They are "Running a server", "Embedding in your app", "Logins and tokens" and "Moving between modes", placed in the sidebar after "Deploying". The server, embedding and export/import flows they describe are the ones the end-to-end suite in `e2e/` runs. GitHub sign-in and buckets are described from their packages' READMEs and tests, not from a run against GitHub or a real bucket. They describe the packages as if published to npm, as the mode A pages do.
7. **The deploy guides (M3) cover Netlify, Vercel, Cloudflare and GitHub Pages**, one page each after "Deploying", which now holds what they share: build command and output folder, pinning Node.js with `.node-version`, and why drafts never reach a build. They were written as Markdown and converted to the JSON in `content/` by a small script, not through the API. What was checked: a starter built from a fresh `git clone` (no `.vandra/`) passes `vandra check` and builds; a build with drafts in `.vandra/drafts`, valid or not, still passes and leaves them out of the output. What was not: none of the four hosts has been deployed to yet, so host settings (Netlify's `NETLIFY_NEXT_PLUGIN_SKIP`, the `wrangler.jsonc` without a Worker script, the GitHub Actions versions) come from each host's documentation in December 2026. On GitHub Pages the guide asks for a custom domain or a `<owner>.github.io` repository, because the starters link from the root of the domain and do not support a base path.
8. **The extension guides (M3) are "Write a store", "Write an auth plugin", "Write a field type", "Write a Studio plugin" and "Publish a package"**, at the end of the sidebar. Each is built around one small package whose code is in `examples/` and runs in `pnpm check`: a key-value store that passes the conformance kit, an auth plugin for an authenticating proxy, a star rating field type with its input on `@vandracms/ui`, and a Studio plugin with a view, a tool and a slot override. A guide shows an example file whole, with a first line naming it (`// src/kv-store.ts`), and `test/guides.test.ts` fails when the page and the file differ. The pages were written as Markdown and converted, as in decision 7. They are drafted on the plugin API before the freeze, so they need a pass when the freeze lands.
9. **The community directory is a page, `/directory/`, built from `src/data/directory.json`**, which `scripts/directory.ts` fetches from npm and which is committed. A build never needs the network, and a change to the list is a reviewed commit. It lists packages with the `vandra` keyword, a name from spec section 08 (`vandra-store-*`, `vandra-assets-*`, `vandra-plugin-*`, scoped or not, and `@vandracms/*` packages other than core, the client, the server, the Studio, the UI kit, the kit and MCP) and a dependency or peer dependency on `@vandracms/core` or `vandra`. The latest version only, deprecated packages left out. Nothing is on npm yet, so it lists nothing.
10. **The connector badge comes from a `conformance.json` in the package**, written from the kit's report and read from the published package through jsDelivr. The directory does not run community stores, which mostly need a service to run, so the badge reads "kit <version> | self-reported" and never "passes". A kit version that is not a version gets no badge, since it is drawn on the image. The format and what the kit should add are in `rfcs/0001-conformance-report.md`. Each listed store and asset store gets an SVG at `/directory/badge/<name>.svg`, for its README.
11. **Search is Pagefind, run over `dist/` at the end of the build.** The site stays static and no query leaves the reader's browser. Guides rank above the reference and the specification for the same words (`searchWeight` in the layout).
12. **Code is highlighted in greys at build time, with Shiki and CSS variables**, so one set of markup serves light and dark, and the guides and the specification look the same.
