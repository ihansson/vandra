# create-vandra

`npm create vandra` (spec section 11). It asks for a project name and a frontend starter, writes a project that keeps its content in local files (mode A, spec section 10), installs dependencies and prints the two commands to run.

```sh
npm create vandra@latest
npm create vandra@latest my-site -- --starter astro --no-install
pnpm create vandra my-site --starter next
```

| Option             | Meaning                                                            |
| ------------------ | ------------------------------------------------------------------ |
| `[folder]`         | The project folder. Asked when left out                            |
| `--starter <name>` | `next`, `astro` or `none`. Asked when left out                     |
| `--no-install`     | Write the files only                                               |
| `--pm <name>`      | `npm`, `pnpm`, `yarn` or `bun`. Default: the one that ran `create` |
| `--link <path>`    | Point the Vandra packages at a local checkout of this repository   |

From code: `createProject({ dir, starter, name?, vandraSpec? })` writes the files and returns the list; `main(argv, io)` is the whole command.

## What a project gets

Every starter has the same base (`templates/base`): `schema.ts` with a `page` type and a `settings` singleton, `vandra.config.ts` with `fsStore` and `fsAssets`, two sample documents, `.mcp.json`, a `.gitignore` that leaves out `.vandra/`, and a README. The starter adds its frontend (`templates/next`, `templates/astro`, `templates/none`), its scripts and its dependencies (`src/starters.ts`).

| Script    | Runs                                          |
| --------- | --------------------------------------------- |
| `studio`  | `vandra dev`: the Studio and API on port 4321 |
| `dev`     | The site's dev server on port 3000            |
| `build`   | `vandra check`, then a static build           |
| `check`   | `vandra check`                                |
| `publish` | `vandra publish`                              |

## The examples

`examples/mode-a-next`, `examples/mode-a-astro` and `examples/mode-a-content` are these starters as create-vandra writes them, with the Vandra packages taken from the workspace. `pnpm check` builds and type-checks them and runs `vandra check` on their content, so a template that stops building fails CI. A test fails when an example drifts from the templates. After changing a template:

```sh
pnpm --filter create-vandra build && pnpm --filter create-vandra sync-examples
```

## Trying a starter before anything is published

```sh
node packages/create-vandra/bin/create-vandra.js ../try-it --starter astro --link .
```

`--link` writes `file:` paths for npm and Bun and `link:` paths for pnpm and Yarn. Every starter works this way. For Next.js, `--link` also writes `turbopack.root` into `next.config.ts`, set to the folder that holds both the project and the checkout, because Turbopack reads nothing outside its root and the linked packages resolve to the checkout (decision 22).

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 11](../../spec/11-packages-and-repository.md). Where the two differ, the specification is right and this list has a bug.

### The project

1. **Pages have a `slug` field, unique, and the homepage is a reference in settings** (`settings.homepage`, required). Using the id as the URL path was the first idea, but the Studio gives new documents generated ids, so editors could not choose a page's address.
2. **The page's rich text relies on core's default `link` annotation.** Core used to have none, so this starter declared it. Since review 9.3 `f.richText()` allows `link` unless the schema names its own annotations, so the starter no longer spells it out (see decision 21).
3. **The two sample documents are the homepage and the settings.** They are written by hand with sorted keys and no system timestamps, which the file store fills in from the file (store-fs decision 3).
4. **`.mcp.json` runs `npx vandra mcp`**, which finds the project's own `vandra` with every package manager.
5. **The config does not turn watching off for builds.** An earlier version carried `watch: process.env.NODE_ENV !== 'production'` on the belief that a watching store would stop a build from exiting. It does not: the file store's watchers never keep a process alive (store-fs decision 14), and the Next.js, Astro and docs builds were run with watching on to confirm it. A setting keyed on `NODE_ENV` would also have turned watching off in any long-lived production process.
6. **The site's dev server runs on port 3000 in both starters**, because `vandra dev` uses 4321, which is also Astro's default.
7. **`build` runs `vandra check` first**, so a dangling reference or a document that no longer fits stops the deploy. Unpublished drafts are only warnings.

### The frontends

8. **Both sites are static.** Next.js uses `output: 'export'` and Astro its default static output, so nothing from Vandra runs in production (spec section 10).
9. **Content is read with `createClient({ config })` in `src/lib/vandra.ts`, and the dev server previews drafts.** While `NODE_ENV` is `development` (`npm run dev`), the client is made with `actor: 'local'` and `perspective: 'draft'`, so the site shows what the Studio has saved, with a dashed "Preview" note at the top. A build has `NODE_ENV` set to `production`, reads published content only, and could not use `actor: 'local'` anyway. `VANDRA_PREVIEW=off` turns preview off in the dev server. Draft pages with no slug yet are left out of the page list.
10. **Rich text is rendered with `@portabletext/react` (Next.js) and `@portabletext/to-html` (Astro)**, the Portable Text project's own renderers, MIT licensed, from the same family as core's converter.
11. **A Next.js static export needs at least one path for `[slug]`**, so when the homepage is the only page `generateStaticParams` returns a placeholder `_`, which renders as a 404 page.
12. **The starters use TypeScript 5.9, not the 7.0 the monorepo uses.** The frameworks' type tooling has not been tried with 7.0 here. Astro components are not type-checked (`astro check` needs `@astrojs/check`); `.ts` files are.

### The command

13. **It asks for nothing but the name and the starter** (spec section 11). Without a terminal it uses `my-site` and Next.js, and flags override both.
14. **It refuses a folder that holds anything but `.git`, editor folders, `LICENSE` and OS clutter**, and when it fails part way it removes only what it wrote.
15. **It does not run `git init`.** `vandra dev` names the local user from git config, which works without a repository, and many people make the project inside an existing one.
16. **Every Vandra package is written at create-vandra's own version**, `^<version>`, since the packages are versioned together until 1.0. `@vandracms/studio` is a dev dependency: only `vandra dev` loads it.
17. **The package manager is the one that ran `create`**, read from `npm_config_user_agent`. The printed commands use its syntax (`npm run studio`, `pnpm studio`).
18. **Template files npm would drop or treat specially are stored with a leading underscore** (`_gitignore`, `_mcp.json`) and renamed when written.

### The repository

19. **The examples are generated, not hand-written**, and each gets a `turbo.json` whose inputs are all of its tracked files, since `content/` and `schema.ts` change the build as much as `src/` does.
20. **`biome.json` turns off the unused-import rules for `.astro` files**, since Biome reads only an Astro component's frontmatter and reports every import the template uses as unused. **It also skips every `content` folder**: Biome puts short arrays on one line and the file store writes one item per line, so the two would rewrite each other's files.
21. **The starter schema's `body` declares `markdownBlocks`** (code, image by URL, table, horizontal rule) and relies on the default `link` annotation, so an agent's Markdown with a code fence or a table is accepted in a new project. Both sites render the four blocks with a few lines in their page view.
22. **`--link` with the Next.js starter writes `turbopack.root` into `next.config.ts`**, as an absolute path to the deepest folder holding both the project and the checkout, with a comment saying why. Turbopack (the default for `next dev` and `next build` in Next.js 16) reads no file outside its root, so without it a linked project fails with "Can't resolve 'vandra'". The line is only written with `--link`: a project made from npm never needs it, and the examples in the repository sit inside the workspace already. Paths in `package.json` are absolute with `--link` too, so a linked project is tied to the machine that made it either way.
23. **Preview is live, with click to edit.** The Next.js and Astro starters install `@vandracms/preview` and set `preview` in `vandra.config.ts` to the dev server, `http://localhost:3000` (pages at `/<slug>`, settings at `/`), so the Studio's Preview button works. In preview the client adds `stega: true`, the homepage is also served at its slug so every page has an address, and the layout renders `<VandraPreview server={vandraUrl} />` (Next.js) or a `Preview.astro` component that calls `enablePreview` (Astro). `vandraUrl` is `VANDRA_URL` or `http://127.0.0.1:4321`. The content-only starter has no site and none of this. The Next.js `[slug]` route leaves `dynamicParams` on: with it off, the dev server answers a page from the render before, so a change showed one save late.
24. **The Next.js starter draws images with a plain `<img>`, not `next/image`.** The framed image places the editor's crop and focus point with CSS from `imageFrame` and `cssFrame` around the asset's own address, so it needs no image loader configured before the first page shows. A site that wants `next/image` can use `nextImage` from `@vandracms/client/image`. The lint rule that asks for `next/image` is off for the template and `examples/mode-a-next` in `biome.json`, which also lints the templates as React so their rule comments are checked.
