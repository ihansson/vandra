# 10. Deployment modes

There are four ways to run Vandra, and a project can move between them by changing its config. Three are built: A, C and D. Mode B is designed and waits for the GitHub store. The first one needs no accounts, no server and no money, and is the one `npm create vandra` sets up.

| Mode | Content lives in | Production server | Who edits | Best for |
| --- | --- | --- | --- | --- |
| A. Local files | The project's git repository | None | Developers, and agents in the repository | Solo developers and small sites |
| B. Git-backed Studio | A GitHub repository, through its API | One small function for the Studio | Anyone with a login | Sites with non-technical editors and no database |
| C. Server and database | SQLite or Postgres | A Vandra server | Anyone with a login | Larger teams, many editors, runtime content |
| D. Embedded | Any store | The user's own app | Depends on the store | One deployment for site and CMS |

## Mode A: local files

```
my-site/
  schema.ts
  vandra.config.ts
  content/            # published documents, committed
  public/media/       # published assets, committed
  .vandra/            # local drafts, unpublished uploads, history and cache, ignored by git
  src/                # the frontend
```

- `vandra dev` starts the Studio and the HTTP surface on localhost, bound to the loopback interface with no auth.
- The frontend reads content with the in-process client at build time. Nothing from Vandra runs in production.
- The frontend's dev server reads drafts as the local user, so local preview is the dev server itself. See [section 09](09-content-lifecycle.md).
- A new upload waits in `.vandra/assets` and moves into `public/media/` when the first document that uses it is published, so an unpublished image is never committed or deployed.
- An agent uses `vandra mcp` over stdio, or edits the JSON files directly.

There are three separate steps, and the Studio and documentation name them consistently:

| Step | What happens | Where the content is |
| --- | --- | --- |
| Save | The Studio saves a draft | `.vandra/drafts`, on this machine only |
| Publish | The draft passes complete validation and becomes the content file | `content/`, as an uncommitted change |
| Deploy | The developer commits and pushes | The repository, and then the live site |

Drafts are never committed by default, so an unfinished page cannot leak into the repository or the build. Published changes are ordinary file changes, reviewed in a pull request like code. The Studio header and `vandra check` show the number of unpublished drafts, which is the guard against pushing and finding a page missing.

A developer who prefers no draft step sets `drafts: false` in the store options. Every save then writes to `content/` directly and git branches serve as drafts.

This mode is the product's main promise: a real CMS with types, a UI and AI access, and nothing to sign up for.

What it does not do is stated in the docs page "Limits of local files": drafts, history and who last changed a document are local to one machine, and there is no shareable preview link. Two git branches that edit different fields of one document merge cleanly, since nothing in the file changes on every save ([section 06](06-connectors.md#the-file-store)).

## Mode B: git-backed Studio

Designed, not built, and not on the way to 1.0. Its connectors are under "Later" in [section 12](12-roadmap.md).

The repository is the same one used in mode A. The difference is that editors use a hosted Studio instead of a checkout.

- The Studio and a Vandra server run as a single function on any host. The server uses `@vandra/store-github` and `@vandra/assets-github`, so the repository is the only storage.
- Editors log in through an auth plugin. With `@vandra/auth-github`, repository permissions decide who can edit.
- **Saving a draft commits to the `vandra-drafts` branch.** The production branch is untouched, so drafts cause no production builds and add nothing to its history.
- **Publishing is one commit to the production branch**, containing the documents and any newly used assets. That commit triggers the host's normal build.
- Developers keep working locally in mode A against the same repository. Published content is shared through the production branch. Drafts are not shared between the two: a hosted draft lives on the drafts branch and a local draft lives on the developer's machine.

What this mode needs and where it stops:

- A GitHub account and a host for one function. Many hosts have a free tier that covers this, but that is the host's offer and not a promise Vandra can make.
- A host that builds every branch must be told to skip `vandra-drafts`. The setup guide covers the common hosts.
- The GitHub API is rate limited and every write is a commit, so this mode suits tens of edits per hour.
- Queries run through core's own engine over a copy of the content tree that is refreshed when the branch head changes. On a serverless host a small key-value cache avoids refetching the tree on every cold start.
- Media is committed to the repository with a per-file size limit. A site with video or a large library should configure a bucket.

## Mode C: server and database

- `@vandra/server` runs on Node, Bun, Deno or a Workers-style runtime with `@vandra/store-sqlite` or `@vandra/store-postgres` and an asset store.
- Frontends fetch content at build time or at request time, through the typed client or plain HTTP.
- The webhooks plugin triggers rebuilds for static frontends. CDN caching with cache tags covers dynamic ones.
- MCP is served at `/mcp` for agents with tokens.
- `vandra start` runs all of it on one origin: the API, MCP and the Studio, behind the config's auth plugins.

A single SQLite file on a small server is a complete, production setup for most marketing sites, run as one instance. Postgres is for multiple server instances and larger teams.

## Mode D: embedded

The server is a function from `Request` to `Response`, so it mounts inside an existing app.

```ts
// app/cms/[...vandra]/route.ts in a Next.js project
import { createHandler } from '@vandra/server'
import { downloadUrl } from '@vandra/server/node'
import config from '@/vandra.config'

const handler = createHandler(config, { basePath: '/cms', download: downloadUrl })
export { handler as GET, handler as HEAD, handler as POST, handler as PUT, handler as OPTIONS }
```

The site and its CMS deploy together, the Studio lives at `/cms`, and server-side code queries content in-process with no network hop. Adapters are thin: one file each for the common frameworks, maintained as examples more than packages.

## What works in each mode

| Feature | A. Local files | B. Git-backed Studio | C. Server and database | D. Embedded |
| --- | --- | --- | --- | --- |
| Typed queries | Yes | Yes | Yes | Yes |
| Studio | Local only | Hosted | Hosted | Hosted |
| Drafts and publish | Yes, drafts stay local | Yes | Yes | By store |
| History and restore | Local revision log, and git for what is committed | Through git | Yes | By store |
| Safe concurrent editing | Yes | Yes | Yes | Yes |
| Logins and roles | Not needed | Plugins | Plugins | Plugins |
| HTTP API in production | No | Yes | Yes | Yes |
| MCP | stdio | HTTP | HTTP | HTTP |
| Query at request time | No | Possible, not advised | Yes | Yes |
| Full text search | Basic | Basic | Yes | By store |
| Multiple server instances | Not applicable | Yes | Postgres only | By store |
| Scheduled publishing | Plugin, while `vandra dev` runs | Plugin, with a cron | Plugin | Plugin |
| Accounts needed | None | GitHub and a host | A host | The app's own hosting |

"By store" means the answer is whatever the chosen connector declares.

## Moving between modes

| From | To | Steps |
| --- | --- | --- |
| A | B | Add `store-github`, `assets-github` and an auth plugin to the config for the hosted environment. Deploy the Studio. Published content and media do not move |
| A or B | C | `vandra export`, change the store in config, `vandra import` |
| C | A | `vandra export` to a new folder, then `vandra import` into a config whose store is the file store on the repository's content folder. The archive's own layout (`content/`, `drafts/`, `assets/`, a manifest) does not drop straight into a content folder, and `vandra export --force` only ever replaces an earlier export |
| C | D | Replace the standalone server with the mounted handler. No content moves |

A config can select its store by environment, so a project can run mode A on a developer's machine and mode C in production from the same file.

## Environments

Vandra has no built-in notion of datasets or environments. An environment is a deployment with its own store. Copying production content to staging is `vandra export` followed by `vandra import`, and in git-backed modes a branch is an environment.

## Security baseline for hosted modes

- The server refuses to start without an auth plugin unless `auth: 'none'` is set explicitly.
- Unauthenticated access is limited to reading published content, and can be turned off. Reading drafts requires the `documents.readDrafts` permission, which logged-in readers of a private site do not have by default. The server logs at startup whether published content is public.
- Tokens are stored hashed, carry an action scope and an optional list of types, and default to the `draft` scope. A token is read from the `Authorization` header only, never from the query string, and every refusal has one message.
- A session lasts 7 days by default, and one person's sessions can be ended without signing everybody out ([section 08](08-plugins-and-auth.md)).
- **Requests authenticated by cookie** must have a JSON content type (or, for uploads, a custom header that a plain HTML form cannot send) and an `Origin` that matches the allowed list. Session cookies are `HttpOnly`, `Secure` and `SameSite=Lax`. Together these prevent another site from acting as a logged-in editor. Requests authenticated by a token in the `Authorization` header are not subject to the origin rule. The same rule applies to a plugin's own routes.
- **A hosted server binds wherever it is told.** Behind a proxy that ends TLS it is given its public address (`publicUrl`, or `--url`), and each request is read as addressed to that origin. `X-Forwarded-*` headers are not read, because trusting them depends on the proxy.
- Cross-origin requests are denied unless origins are listed in the config.
- Asset uploads by URL only fetch public addresses, pin the address they checked, and enforce a size limit. A hosted handler that was given no downloader refuses upload by URL and names the one to pass, `downloadUrl` from `@vandra/server/node`.
- Uploads are buffered whole, because the key is the hash of the file, so the default limit is 25 MB. Larger media belongs on an asset store with signed direct upload.
- Uploaded files are served from the asset store with their stored content type and never executed.
- Rate limiting is left to the host or a plugin, since the right answer depends on the platform.
