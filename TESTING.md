# Trying Vandra by hand

A walk through Vandra as it stands after M3, on a Mac. Steps 1 to 8 are the local workflow: make a project from this checkout, edit in the Studio, preview drafts in the site, let a coding agent edit through MCP, then check, build, export and import. Steps 9 and 10 run the hosted example with a database and try the M3 additions: roles, sign-in, translations, GraphQL, webhooks, migrations, typegen and a static Studio build. The last section lists the automated suites. All of it takes about an hour, and nothing here needs an account or a network service.

Each step says what to look for. Anything that surprises you is worth noting, since this is what a first user will meet.

## 0. Before you start

- **Node 24.** The repository's tools need it, and the machine's default Node may be older.

  ```bash
  nvm install 24
  nvm use 24
  node --version
  ```

  Every new terminal needs `nvm use 24` again, or run `nvm alias default 24` once.

- **pnpm**, through Corepack: `corepack enable`.
- **A git name.** `vandra dev` records edits under `git config user.name`.
- **Two free ports**: 4321 for the Studio and 3000 for the site. If 3000 is taken, Astro picks the next free one and says so.

## 1. Build the repository

```bash
cd ~/Desktop/Work/vandra-cms
pnpm install
pnpm check
```

`pnpm check` lints, type-checks, tests and builds every package, then runs the type benchmark. It takes a few minutes. The Studio is served from its build, so do this before step 2, and again after pulling changes.

**Look for:** it ends with every task successful. The type benchmark on TypeScript 5.9 runs close to its 1 second budget and can fail on a busy machine. Run `pnpm bench:types` again on a quiet machine if that is the only failure; CI only reports its timings.

## 2. Make a project

```bash
node packages/create-vandra/bin/create-vandra.js ../try-vandra --starter astro --link . --pm pnpm
cd ../try-vandra
```

This is `npm create vandra` with the packages taken from this checkout (`--link .`) instead of npm. Try `--starter next` and `--starter none` too, the second for content without a site.

**Look for:** the time from the command to step 3's Studio (the target is under two minutes from an empty folder), the printed next steps, and the project's `README.md`, which is what a new user reads first.

With `--starter next`, `--link` also sets `turbopack.root` in `next.config.ts` to a folder holding both the project and this checkout, since Turbopack reads nothing outside its root. Plain `pnpm dev` and `pnpm build` then work. The site runs on http://localhost:3000.

## 3. Open the Studio

```bash
pnpm studio
```

Open http://127.0.0.1:4321/studio/.

- Open **Page**, then **Home**. Change the title. The header shows "Saved" and the status turns to "Published, with unpublished changes".
- Make a new page with a title and a slug such as `about`. Add text with bold, a list and a link from the toolbar above the body, and insert a code block, a table and an image with its insert buttons.
- Upload an image in **Media**, or drop one on the page's Image field, then set its crop and focus point.
- Press **Publish**.
- In **Settings**, add the new page to the navigation.
- Press ⌘K for the command palette, and open the **History** tab of Home to compare and restore an earlier version. Try the scheme and density switches.

**Look for:** where the files go. In a Finder or editor window on the project folder:

| After      | Look in                                                         |
| ---------- | --------------------------------------------------------------- |
| Saving     | `.vandra/drafts/page/` (a draft, never committed)               |
| Uploading  | `.vandra/assets/` (the file, private until published)           |
| Publishing | `content/page/*.json`, and the image moves into `public/media/` |
| Any save   | `.vandra/history/` (the local revision log)                     |

`git status` in the project shows what a commit would contain: published content and media only.

## 4. Preview drafts in the site

In a second terminal, in the same folder:

```bash
pnpm dev
```

Open http://localhost:3000.

**Look for:** a dashed "Preview" note at the top, and your unpublished changes on the page. Edit a draft in the Studio and reload the site. A draft page shows up at its slug before it is published. `VANDRA_PREVIEW=off pnpm dev` shows the site as the build will.

## 5. Let a coding agent edit content

The project has a `.mcp.json` that runs `vandra mcp`. With Claude Code:

```bash
claude
```

Start it in the project folder, accept the `vandra` MCP server when asked, and try prompts such as:

- "List the pages and their slugs."
- "Write an FAQ page with five questions about this site, with a table and a code sample, and publish it."
- "Add the FAQ page to the navigation in settings."
- Copy a photo into the project folder, then: "Upload photo.jpg, use it as the home page's image with good alt text, and publish." Files must be inside the project, and an SVG is refused unless the config allows it.
- "Show the history of the home page and restore the version before my last edit."

**Look for:** whether the agent manages using only the tool descriptions, without you explaining Vandra. Its writes appear in the Studio and in the site preview straight away, recorded as your git name plus `:mcp`. A change to `schema.ts` is picked up by the agent without restarting it.

## 6. Check the content

```bash
pnpm check
```

**Look for:** "No errors" and a count of drafts still waiting. Then break something on purpose and run it again:

- Delete the `title` line from a file in `content/page/`. A published page missing a required field is an error.
- Point a reference at an id that does not exist.
- Move a file from `public/media/` into `.vandra/assets/`. `pnpm check` reports a published asset left in staging, and `npx vandra check --fix` moves it back.
- `npx vandra check --json` prints the same report for a script.

Undo with `git checkout content public/media`.

## 7. Publish from the command line and build

```bash
npx vandra publish --dry-run --all
npx vandra publish --all
pnpm build
```

**Look for:** `pnpm build` runs `vandra check` first and stops on errors. The built site in `dist/` has no Preview note and no drafts: make a draft change, build, and check that it is absent.

## 8. Export and import

```bash
npx vandra export ../vandra-backup
node ~/Desktop/Work/vandra-cms/packages/create-vandra/bin/create-vandra.js ../try-import --starter none --link ~/Desktop/Work/vandra-cms --pm pnpm
cd ../try-import
npx vandra import ../vandra-backup --overwrite
pnpm check
```

**Look for:** every document, draft and asset file arrives, and `check` passes. Without `--overwrite` the import refuses because the new project already has a home page and settings.

## 9. A hosted server with a database

The repository's `examples/hosted` is one project that runs unchanged with local files (mode A), as a Vandra server on a database (mode C) and embedded in an app (mode D). Make an admin token, move the content into SQLite and start the server:

```bash
cd ~/Desktop/Work/vandra-cms/examples/hosted
node -e "import('@vandra/auth-token').then(async (t) => { const token = t.newToken('admin'); console.log(token); console.log(await t.hashToken(token)) })"
pnpm run export ./data/archive
DATABASE_URL=./data/content.db pnpm run import ./data/archive
DATABASE_URL=./data/content.db VANDRA_ADMIN_TOKEN_HASH=<the hash> pnpm start
```

Open http://localhost:4321/studio/ and sign in with the token. `pnpm run app` with the same environment runs mode D instead: the site at http://localhost:3000/ and the Studio at http://localhost:3000/cms/studio/. `data/` is git-ignored, so delete it to start again.

**Look for:** the Studio asks for a sign-in, and a visitor without one sees published content only: `curl localhost:4321/v1/documents/home` answers, `curl -X POST localhost:4321/v1/op/documents.create -H 'content-type: application/json' -d '{}'` is refused.

## 10. The M3 additions

Still in `examples/hosted`, with the server from step 9 running:

- **Translations.** Make a **News** item, then open its **Translations** tab: English is the source and German is missing. Start the German version, edit it beside the English one, then change the English title: German turns "Out of date". The **Translations** screen on the rail lists what is missing in each language. This tab and screen are a Studio plugin, from `vandra.studio.ts`.
- **GraphQL.** `curl -s localhost:4321/plugins/graphql -H 'content-type: application/json' -d '{"query":"{ allPage { items { title slug } } settings { title } }"}'` answers what `/v1/query` answers. `perspective: DRAFT` needs a token.
- **Roles.** `curl -s localhost:4321/v1/op/system.permissions -X POST -H 'content-type: application/json' -H "authorization: Bearer <the token>" -d '{}'` lists what the token may do. People who sign in get roles from `@vandra/access-roles`; see the example's README for OpenID Connect sign-in with roles from the provider's groups. The end-to-end suite runs that against a fake provider.
- **Webhooks.** Restart the server with `WEBHOOK_URL=<a receiver>` and `WEBHOOK_SECRET=<32+ characters>` (a request bin works, or `npx http-echo-server` on localhost), publish something, and look at the signed request.
- **Migrations.** Stop the server, write a file in `migrations/` as `packages/core/src/migrations/README.md` shows, and run `DATABASE_URL=./data/content.db pnpm run migrate --dry-run`, then without `--dry-run`, then with `--status`.
- **Types and the static Studio.** `pnpm run typegen` writes `vandra.types.d.ts` from the schema (`--check` fails when it is stale). `pnpm run build` writes the Studio with its plugins to `dist/studio`, static files that talk to a server on the same origin.

## 11. Read the docs site

The docs are a Vandra project too, in `docs/` of the repository:

```bash
cd ~/Desktop/Work/vandra-cms/docs
pnpm studio
```

In another terminal, `pnpm dev`, then open the address it prints. Reading "Getting started" and "Limits of local files" against what you just did is a good test of the docs.

## 12. The Next.js starter

```bash
cd ~/Desktop/Work/vandra-cms/examples/mode-a-next
pnpm studio
```

and `pnpm dev` in a second terminal. It is the same project a linked `--starter next` makes in step 2, kept in the repository so `pnpm check` builds it. Publishing here changes tracked files in the repository, so finish with `git checkout examples`.

## Stopping

Ctrl-C in each terminal. If an Astro dev server keeps running in the background, `npx astro dev stop` in its folder stops it.

## The automated suites

`pnpm check` runs the unit tests of every package and the end-to-end suite in `e2e/`: the hosted example in modes A, C and D with every M3 plugin on, a fake OpenID Connect provider and a webhook receiver, and export and import between every pair of stores. CI also runs modes C and D on a real Postgres server.

The browser checks are not part of `pnpm check`. They need `pnpm build` first and Playwright's Chromium (`npx playwright install chromium` once). Each starts its own server:

```bash
pnpm --filter @vandra/studio e2e         # the Studio on its demo project: editing, history, conflicts
pnpm --filter @vandra/studio e2e:a11y    # WCAG 2.2 AA with axe on every screen, every task by keyboard
pnpm --filter @vandra/studio e2e:bundle  # the prebuilt Studio against the real server
pnpm --filter @vandra/studio e2e:plugins # a project's vandra.studio.ts: views, tools, slot overrides, reload
pnpm --filter @vandra/studio e2e:hosted  # sign-in, preview links and direct uploads on a hosted server
pnpm --filter @vandra/i18n e2e           # the Translations tab and screen
```

`e2e` and `e2e:a11y` start the demo's Vite dev server on a free port. To run them against one you started yourself (`pnpm --filter @vandra/studio dev`, on http://localhost:5175), set `STUDIO_URL=http://localhost:5175`.

## What still needs a person

The M3 exit criteria that code cannot meet:

- A store and an auth plugin written by someone outside the core team, passing the conformance kit and listed in the directory.
- Two external production sites on Vandra.
- Moderated usability testing with five new users, including non-developers.
- A deploy from each mode A guide (`docs/`) on the real host, which needs accounts there.

Nothing is on npm yet, which is why projects are made with `--link`. Timestamps in content files can still cause git conflicts between branches. See the docs page "Limits of local files" for the rest.
