<p align="center">
  <img src=".github/assets/mark.svg" alt="Vandra" width="72" height="72">
</p>

<h1 align="center">Vandra</h1>

<p align="center">
  <strong>The TypeScript headless CMS you connect to anything and run anywhere.</strong><br>
  Start with JSON files in your repository. Move to SQLite or Postgres later, with the same schema and the same queries.
</p>

<p align="center">
  <a href="https://github.com/ihansson/vandra/actions/workflows/ci.yml"><img src="https://github.com/ihansson/vandra/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/ihansson/vandra" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=node.js&logoColor=white" alt="Node 22.13 or later">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/status-pre--release-orange" alt="Pre-release">
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#deployment-modes">Deployment modes</a> ·
  <a href="#packages">Packages</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

Vandra is a free, open source headless CMS written in TypeScript. The editing UI, the content API and the data store are separate layers joined by connectors, so the same project can keep its content in local files, SQLite or Postgres, and can run with no server at all, as a standalone server, or mounted inside your own app.

Your content model is a TypeScript file. Query result types are inferred straight from it, with no code generation step, so a query that names a missing field fails to compile. Content is edited in the **Studio**, over the **HTTP API**, or by a **coding agent over MCP**, and every operation works the same way through all three.

> [!NOTE]
> **Vandra is pre-release.** Nothing is published to npm yet, so the quick start below runs from a clone of this repository. The plugin API was frozen at milestone M3. Changes since then only add to it, and each package's `api.md` records every one.

## Features

- **Schema in TypeScript, types for free.** `defineSchema` describes your types and fields. The typed client infers every query's result from it, and wrong queries are compile errors.
- **Start with files.** In local mode, published content is JSON in `content/`, uploads are files in `public/media/`, and drafts stay on your machine in `.vandra/` until you publish. No account, no database, nothing running in production.
- **Scale to SQL.** Swap the store for SQLite or Postgres and keep your schema and queries. `vandra export` and `vandra import` move content between any two stores, and the end-to-end suite checks that queries return identical results after the move.
- **The Studio.** An accessible editing UI (tested against WCAG 2.2 A/AA with axe) with drafts and publishing, rich text, media with crop and focus point, version history and restore, a command palette, and light and dark schemes.
- **Built for coding agents.** `vandra mcp` gives an agent the same document, asset and history operations the Studio uses, with tool descriptions it can work from alone. Agents can read and write rich text as Markdown.
- **Connectors for everything.** Stores, asset stores, auth, fields, webhooks and Studio plugins all share one plugin API, and `@vandracms/connector-testkit` checks a new store against the same conformance suite the first-party ones pass.
- **Ready for teams.** Roles with per-type and per-operation rules, sign-in with GitHub or any OpenID Connect provider, scoped API and agent tokens, signed webhooks, translations with per-locale status, content migrations, and an optional read-only GraphQL API.
- **Editorial workflow.** Scheduled publishing and unpublishing, releases that gather documents to preview and publish together, comment threads with mentions on documents and fields, and images resized and cropped on the server from signed addresses.
- **Starters.** `create-vandra` scaffolds a project with a Next.js site, an Astro site, or content only. For a fuller start, see the [starter kits](#starter-kits).

## Quick start

You need Node 22.13 or later (the repository's own tooling wants Node 24, as `.nvmrc` says) and pnpm.

```bash
git clone https://github.com/ihansson/vandra.git
cd vandra
pnpm install
pnpm build
```

Make a new project that uses the packages from your clone, then open the Studio:

```bash
node packages/create-vandra/bin/create-vandra.js ../my-site --starter astro --link . --pm pnpm
cd ../my-site
pnpm studio    # the Studio on http://127.0.0.1:4321/studio/
pnpm dev       # the site on http://localhost:3000, with your drafts in preview
```

Use `--starter next` for Next.js or `--starter none` for content without a site. Once the packages are published, this will be `npm create vandra`.

### Starter kits

Four whole projects to copy, each with its own schema, sample content and screenshots. Clone one beside your Vandra clone, which must sit in a folder called `vandra-cms`: until the packages are on npm, the kits link them from `../vandra-cms`.

| Kit                                                                          | Built with      | What it shows                                                                                                 |
| ---------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------- |
| [Site configurator](https://github.com/ihansson/vandra-starter-configurator) | Next.js         | A marketing site editors put together from sections, layouts and site-wide styles                             |
| [News platform](https://github.com/ihansson/vandra-starter-news)             | Next.js, SQLite | Reporter, editor and admin roles, embargoed stories, feeds and a JSON-LD API                                  |
| [Micro site](https://github.com/ihansson/vandra-starter-micro)               | Astro           | A few pages for a launch, an event or a campaign, on local files                                              |
| [Shop](https://github.com/ihansson/vandra-starter-shop) (beta)               | Next.js, Stripe | A catalogue in the repository, Stripe Checkout, and orders in the Studio. In progress, not for production use |

A schema looks like this:

```ts
// schema.ts
import { defineSchema, defineType, f, markdownBlocks } from 'vandra'

export const schema = defineSchema({
  types: [
    defineType({
      name: 'page',
      fields: {
        title: f.string().required(),
        slug: f.string().required().unique(),
        image: f.asset({ accept: 'image/*' }),
        body: f.richText({ blocks: markdownBlocks }),
      },
    }),
  ],
})
```

And the frontend reads it with a typed client:

```ts
import { createClient } from '@vandracms/client'
import config from './vandra.config'

const vandra = createClient({ config })

// Typed as { title: string; slug: string } | null, inferred from the schema
const page = await vandra.from('page').select({ title: true, slug: true }).where({ slug: 'about' }).first()
```

To let a coding agent edit content, start it in the project folder. The starter's `.mcp.json` already runs `vandra mcp`.

The docs go further, from getting started to running a hosted server.

## Deployment modes

One config can pick its store from the environment, so a project commonly runs locally on a developer's machine and on a server in production from the same file.

| Mode                       | Content lives in            | What runs in production                                                         | Best for                                                   |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **A. Local files**         | JSON in your git repository | Nothing. The site reads content at build time and deploys as a static site      | Solo developers and small sites                            |
| **C. Server and database** | SQLite or Postgres          | `vandra start`: the API, the Studio and MCP at `/mcp`, behind your auth plugins | Teams, non-technical editors, content read at request time |
| **D. Embedded**            | Any store                   | Your own app, with the handler mounted at a path such as `/cms`                 | One deployment for the site and its CMS                    |

Embedding is one route file, because the server is a function from `Request` to `Response`:

```ts
// app/cms/[...vandra]/route.ts in a Next.js project
import { createHandler } from '@vandracms/server'
import { downloadUrl } from '@vandracms/server/node'
import config from '@/vandra.config'

const handler = createHandler(config, { basePath: '/cms', download: downloadUrl })
export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as OPTIONS }
```

The docs include deploy guides for Netlify, Vercel, Cloudflare and GitHub Pages.

## Packages

Every package lives in [`packages/`](packages) and has its own README.

| Package                                   | What it does                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| [`vandra`](packages/vandra)               | The package projects install, and the `vandra` command line                    |
| [`create-vandra`](packages/create-vandra) | Project scaffolding, with Next.js, Astro and content-only starters             |
| [`@vandracms/core`](packages/core)        | Schema, types, queries, operations, validation, plugins and Markdown rich text |
| [`@vandracms/client`](packages/client)    | The typed client, over HTTP or in-process                                      |
| [`@vandracms/server`](packages/server)    | The HTTP API, standalone or mounted in your app                                |
| [`@vandracms/studio`](packages/studio)    | The editing UI                                                                 |
| [`@vandracms/ui`](packages/ui)            | The Studio's design system: tokens and accessible primitives                   |
| [`@vandracms/mcp`](packages/mcp)          | The MCP server for coding agents                                               |
| [`@vandracms/preview`](packages/preview)  | Live preview and click to edit for the site's own pages                        |

**Stores and asset stores**

| Package                                                        | What it does                                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`@vandracms/store-fs`](packages/store-fs)                     | JSON files on disk, with local drafts and history                           |
| [`@vandracms/store-sqlite`](packages/store-sqlite)             | One SQLite file, with queries, history and full-text search in the database |
| [`@vandracms/store-postgres`](packages/store-postgres)         | Postgres, the same, for several server instances                            |
| [`@vandracms/store-memory`](packages/store-memory)             | The in-memory reference store                                               |
| [`@vandracms/assets-fs`](packages/assets-fs)                   | Uploads in a local folder, staged until published                           |
| [`@vandracms/assets-s3`](packages/assets-s3)                   | Uploads in an S3-compatible bucket, direct and signed                       |
| [`@vandracms/assets-vercel-blob`](packages/assets-vercel-blob) | Uploads in Vercel Blob, direct and checked against their hash               |
| [`@vandracms/connector-testkit`](packages/connector-testkit)   | The conformance suite for anyone writing a store                            |

**Auth, access and plugins**

| Package                                            | What it does                                                 |
| -------------------------------------------------- | ------------------------------------------------------------ |
| [`@vandracms/auth-token`](packages/auth-token)     | API and agent tokens, hashed, with action and type scopes    |
| [`@vandracms/auth-github`](packages/auth-github)   | Sign in with GitHub                                          |
| [`@vandracms/auth-oidc`](packages/auth-oidc)       | Sign in with any OpenID Connect provider                     |
| [`@vandracms/access-roles`](packages/access-roles) | Named roles with per-type and per-operation rules            |
| [`@vandracms/webhooks`](packages/webhooks)         | Signed HTTP callbacks on document events, with retries       |
| [`@vandracms/fields`](packages/fields)             | Slug, colour, URL and SEO fields, with their Studio inputs   |
| [`@vandracms/graphql`](packages/graphql)           | An optional, read-only GraphQL API generated from the schema |
| [`@vandracms/i18n`](packages/i18n)                 | Translations: status per locale and side-by-side editing     |
| [`@vandracms/schedule`](packages/schedule)         | Publish or unpublish at a set time                           |

## Documentation

The documentation site is itself a Vandra project, in [`docs/`](docs). Read it at [docs.vandracms.dev](https://docs.vandracms.dev), or run it locally:

```bash
pnpm --filter vandra-docs dev    # http://localhost:3000
```

It covers getting started, the content model, reading content, working with agents, the CLI, running a server, embedding, logins and tokens, moving between modes, deploying to four hosts, and guides for writing your own store, auth plugin, field type and Studio plugin. It also renders the specification at `/spec/`.

Also in this repository:

- [`spec/`](spec/README.md): the specification. What Vandra is, how it is put together, what it promises, and the roadmap to 1.0
- [CONTRIBUTING.md](CONTRIBUTING.md): how the repository is laid out, how to work on it, and every automated suite
- [SECURITY.md](SECURITY.md): how to report a vulnerability, privately
- [GOVERNANCE.md](GOVERNANCE.md) and the [code of conduct](CODE_OF_CONDUCT.md): how decisions are made and what is expected of everyone
- [`rfcs/`](rfcs): proposals for changes to core interfaces
- `packages/*/api.md`: the frozen plugin API of each package

## Contributing

Contributions are welcome, from bug reports to new connectors. Read [CONTRIBUTING.md](CONTRIBUTING.md) to set up the repository and run the checks. Changes to core interfaces start as an RFC in [`rfcs/`](rfcs).

## Community

- **Bugs and feature requests:** [GitHub Issues](https://github.com/ihansson/vandra/issues)
- **Changes to core interfaces:** an RFC pull request to [`rfcs/`](rfcs)
- **Third-party packages:** the docs site has a [community directory](https://docs.vandracms.dev/directory/) that lists stores and plugins published to npm with the `vandra` keyword, with a conformance badge for stores that pass the testkit

## License

Vandra is [MIT licensed](LICENSE). The documentation is under [CC BY 4.0](docs/LICENSE).
