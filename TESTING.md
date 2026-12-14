# Trying Vandra by hand

A walk through the M1 local alpha on a Mac: make a project from this checkout, edit in the Studio, preview drafts in the site, let a coding agent edit through MCP, then check, build, export and import. It takes about half an hour. Nothing here needs an account or a network service.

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

**Look for:** it ends with every task successful. The type benchmark on TypeScript 5.9 runs close to its 1 second budget and can fail on a busy machine. Run `pnpm bench:types` again if that is the only failure.

## 2. Make a project

```bash
node packages/create-vandra/bin/create-vandra.js ../try-vandra --starter astro --link . --pm pnpm
cd ../try-vandra
```

This is `npm create vandra` with the packages taken from this checkout (`--link .`) instead of npm. Try `--starter next` and `--starter none` too, the second for content without a site.

**Look for:** the time from the command to step 3's Studio (the M1 target is under two minutes from an empty folder), the printed next steps, and the project's `README.md`, which is what a new user reads first.

With `--starter next`, `--link` also sets `turbopack.root` in `next.config.ts` to a folder holding both the project and this checkout, since Turbopack reads nothing outside its root. Plain `pnpm dev` and `pnpm build` then work. The site runs on http://localhost:3000.

## 3. Open the Studio

```bash
pnpm studio
```

Open http://127.0.0.1:4321/studio/.

- Open **Page**, then **Home**. Change the title. The header shows "Saved" and the status turns to "Published, with unpublished changes".
- Make a new page with a title and a slug such as `about`. Add text with bold, a list and a link, and try **+ Code**, **+ Table** and **+ Image** in the body.
- Upload an image in **Media**, or in the page's Image field.
- Press **Publish**.
- In **Settings**, add the new page to the navigation.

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

## 9. Read the docs site

The docs are a Vandra project too, in `docs/` of the repository:

```bash
cd ~/Desktop/Work/vandra-cms/docs
pnpm studio
```

In another terminal, `pnpm dev`, then open the address it prints. Reading "Getting started" and "Limits of local files" against what you just did is a good test of the docs.

## 10. The Next.js starter

```bash
cd ~/Desktop/Work/vandra-cms/examples/mode-a-next
pnpm studio
```

and `pnpm dev` in a second terminal. It is the same project a linked `--starter next` makes in step 2, kept in the repository so `pnpm check` builds it. Publishing here changes tracked files in the repository, so finish with `git checkout examples`.

## Stopping

Ctrl-C in each terminal. If an Astro dev server keeps running in the background, `npx astro dev stop` in its folder stops it.

## What is not there yet

- No logins, and nothing hosted: `vandra dev` is for your own machine only (M2).
- The Studio has no history screen, no preview pane, no crop or hotspot controls, and no custom inputs.
- Drafts and preview live on one machine. There is no preview link to share.
- Timestamps in content files can cause git conflicts between branches (held for the Keystatic trial).
- Nothing is on npm yet, which is why projects are made with `--link`.

See the docs page "Limits of local files" for the rest.
