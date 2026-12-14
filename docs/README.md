# The Vandra docs

The documentation site, itself a Vandra project in local files (mode A, spec section 11). It covers modes A, C and D; mode B (the git-backed Studio) comes with M3.

```sh
pnpm --filter vandra-docs studio   # edit the docs in the Studio, on http://127.0.0.1:4321
pnpm --filter vandra-docs dev      # the site, on http://localhost:3000
pnpm --filter vandra-docs build    # vandra check, then a static build in dist/
```

An agent can edit the docs through `.mcp.json` in this folder, which runs `vandra mcp`. Ask for `richText: 'markdown'` to read and write the pages as Markdown.

| Path                    | What it is                                                  |
| ----------------------- | ----------------------------------------------------------- |
| `schema.ts`             | A `doc` type and a `settings` singleton holding the sidebar |
| `content/doc/<id>.json` | One file per page. The id is the slug                       |
| `src/lib/vandra.ts`     | Queries, and the HTML for the `code` and `table` blocks     |

To add a page, create a doc in the Studio and add it to the sidebar in Settings.

## Choices made where the spec was silent

1. **The site is Astro, built from the Astro starter**, with a sidebar instead of a header menu. It is a workspace package (`vandra-docs`), so `pnpm check` builds it and runs `vandra check` on its content.
2. **Code samples and tables are custom rich text blocks** (`code` with `language` and `code`, `table` with rows of cells, the first row the header). Core's Markdown conversion refuses code fences and tables (rich-text choice 18, decision review 2.9), and docs need both. Table cells are plain strings; `` `code` `` in a cell is shown as code, and nothing else is formatted.
3. **The first version was written as Markdown and imported once through `vandra mcp`**, with `documents_create` and `richText: 'markdown'`, code fences and tables turned into `json:object` fences first, then `documents_publish`. That was also a trial of the M1 agent exit criterion. The Markdown was not kept: the JSON in `content/` is the source now.
4. **Doc ids are their slugs**, chosen at import, so the files are easy to find. Docs made in the Studio get generated ids, which is fine since URLs use the slug.
5. **The docs say plainly what mode A does not do** (page "Limits of local files"), including the open items from the decision review that a user would hit: uploads are public once deployed (1.4), `_updatedAt` conflicts in git merges (1.7), and no draft preview in the site (1.5). Those pages need updating if the decisions change.
6. **The hosted pages (M2) were written through the API of `vandra dev`**: `documents.create` with `richText: 'markdown'` and `json:object` fences for code and tables, then `documents.publish`, as choice 3. They are "Running a server", "Embedding in your app", "Logins and tokens" and "Moving between modes", placed in the sidebar after "Deploying". The server, embedding and export/import flows they describe are the ones the end-to-end suite in `e2e/` runs. GitHub sign-in and buckets are described from their packages' READMEs and tests, not from a run against GitHub or a real bucket. They describe the packages as if published to npm, as the mode A pages do.
