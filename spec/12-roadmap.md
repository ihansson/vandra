# 12. Roadmap

Vandra was built in an order chosen to retire the riskiest claims first: that types can be inferred at acceptable editor speed, and that a file store can be made fully queryable. Milestones M0 to M3 are built. What remains is 1.0. No dates are given.

| Milestone | Outcome | State |
| --- | --- | --- |
| M0. Core proof | Schema, inference and queries working against an in-memory store | Built |
| M1. Local alpha | `npm create vandra` gives a usable CMS on local files | Built |
| M2. Database beta | Logins, SQL stores, the hosted API and remote MCP | Built |
| M3. Ecosystem | Frozen plugin API, Studio plugins, the Studio's design pass, roles, translation workflow, migrations | Built. Three exit criteria need people outside the project |
| 1.0 | Four editorial and developer features (image transforms, releases, comments, aggregate queries), interface freeze, reference documentation, security review, name checks and the first announced release | Next |

## What is built

**M0. Core proof.** `@vandra/core`: the schema builder, `Doc` inference, both validation levels, the manifest, the JSON query form and typed builder, the in-memory query engine, the operation registry, patches with expected values, access read filters and the separate permission for reading drafts. `@vandra/store-memory`. The type-performance benchmark and the type-level test suite. The Portable Text libraries were checked first hand and a prototype editor built.

**M1. Local alpha.** `@vandra/store-fs` with local drafts, the lean index, the local revision log, the write journal and the id collision check. `@vandra/assets-fs` with staging. The `vandra` CLI. `@vandra/server` on localhost and `@vandra/client` over HTTP and in-process. `@vandra/mcp` over stdio, with upload by file path and Markdown rich text. The first Studio. `create-vandra` with Next.js and Astro starters. The docs site, written in Vandra.

**M2. Database beta.** The hosted HTTP surface with OpenAPI, cache tags, `ETag`, CORS and the cookie request rules. `@vandra/auth-token` and `@vandra/auth-github`. `@vandra/store-sqlite` and `@vandra/store-postgres` on one shared implementation. `@vandra/assets-s3` with signed uploads. History, restore, actor names and the conflict screen in the Studio. MCP over streamable HTTP. `@vandra/fields` and the preview pane. `@vandra/connector-testkit`, passed by every first-party store. One example project that the end-to-end suite runs unchanged in modes A, C and D.

**M3. Ecosystem.** The plugin API reviewed and frozen across its three entry points. Studio plugins through `vandra.studio.ts`. `@vandra/access-roles`, `@vandra/auth-oidc`, `@vandra/webhooks`, `@vandra/i18n` and `@vandra/graphql`. `defineMigration` with `vandra migrate`, `vandra typegen` and `vandra token`. The Studio's design pass: `@vandra/ui`, the three-region shell, theming, and automated WCAG 2.2 AA checks ([section 14](14-studio.md)). The community directory and the self-reported conformance badge. Guides for writing a store, an auth plugin, a field type and a Studio plugin, and deploy guides for Netlify, Vercel, Cloudflare and GitHub Pages.

**Since M3.** Live preview that updates the page in place, with the change feed `GET /v1/events`, and click to edit through source markers in query results, in `@vandra/preview` with a Next.js adapter. Both starters use it in preview. Scheduled publishing and unpublishing in `@vandra/schedule`, with its Studio dialog and screen ([section 09](09-content-lifecycle.md)). In the Studio: live updates from the change feed, who else is editing a document, plugin commands in the command palette, and plugins that add document actions and header badges ([section 14](14-studio.md)). An internal review of the spec against the code and of security, whose fixes are in: a preview link reads as an anonymous request outside its own draft, an asset's file fields are set only by an upload, link addresses are checked by scheme, and every write to a document has a dry run.

## Exit criteria still open

These were set for earlier milestones and code cannot meet them. They stay open until met.

- A store and an auth plugin written by someone outside the project, passing the kit and listed in the directory. This is the real test of goal 6 in [section 01](01-goals-and-principles.md).
- The docs site and at least two external production sites running on Vandra.
- A starter deployed on each host the mode A deploy guides cover, with no steps beyond the guide. The guides are written from each host's documentation and have not been run on the hosts.
- A side-by-side trial against the nearest file-based CMS for the same small site, written up honestly.

## 1.0

Scope, features first. These four were candidates for after 1.0 and were moved in, because they are what a team coming from a hosted CMS misses first. Each is built so that a site that does not use it pays nothing for it.

- **Image transforms.** Two parts. A helper in `@vandra/client` that turns an asset, its crop and its focus point into the address of a sized image, for the host's own optimiser (Next.js, Astro, Cloudflare, imgix), so the crop an editor sets in the Studio reaches the site. And a transform route for a server that has no optimiser in front of it: width, height, fit, format and quality in the address, the crop and focus point applied, results cached, as a plugin so that core keeps no image library. Built: the helper is `@vandra/client/image` and the route `@vandra/images` (section 03).
- **Releases.** A named group of drafts that is previewed together and published together, now or at a set time. It builds on what exists: `documents.publish` already publishes several documents as one, a preview link already narrows what a reader sees as drafts, and `@vandra/schedule` already runs a publish later. Built: `@vandra/releases` ([section 09](09-content-lifecycle.md)).
- **Comments.** Comments on a document and on a field of it, with replies, resolving and mentions, as a plugin with its own document type, so they live in the site's store and need no service. Built: `@vandra/comments` ([section 09](09-content-lifecycle.md)).
- **Aggregate queries.** Counts by group, and the sum, least, greatest and mean of a number field, in the JSON query form and the typed builder, run by the database in the SQL stores and by core's engine elsewhere. Built: groups are a type's own scalar fields, single references, and the year, month or day of a date ([section 05](05-queries.md#aggregates)). GraphQL does not expose aggregates yet.

Also moved in from later: **a Vercel Blob asset store**, so a project deployed on Vercel keeps its media where it already runs. Built: `@vandra/assets-vercel-blob` ([section 06](06-connectors.md#asset-stores)), tested against a stand-in for the Blob API.

Then what 1.0 was already going to be:

- Freeze the store interface, the JSON query form, the HTTP routes and the document format.
- An external security review of the server, the auth plugins and the token model. It should name the hand-written S3 request signing in `@vandra/assets-s3`.
- An external accessibility audit of the Studio.
- Complete reference documentation generated from the operation registry.
- A second look at the governance document and the security policy, which are written ([section 11](11-packages-and-repository.md)), with private vulnerability reporting switched on for the repository.
- Release preparation: check and claim the package names, a home for the repository, domains and the trademark, then the npm publish and the first announced release. Earlier milestones were built and tested from the repository and not announced.

Exit criteria:

- No open issue labelled as a breaking change.
- The four features are built, documented and covered by the end-to-end suite in every mode they apply to.
- Review findings rated high are fixed.
- The name checks have passed, or the project has been renamed before anything is published to npm. The cost accepted by leaving this late: a rename touches every import statement.
- The packages are published and the release is announced.

## Later

Wanted, with no milestone yet. Each is either a connector not yet written or a check against a real service that the test suites only simulate. None blocks 1.0.

Connectors and plugins to add:

- `@vandra/store-github`: Git Data API writes, the drafts branch, the head-keyed content cache and the optional cache adapter. This is what mode B needs ([section 06](06-connectors.md), [section 10](10-deployment-modes.md)), together with a trial of a hosted Studio within API rate limits.
- `@vandra/assets-github`, with size limits, sharing a commit queue with `store-github`.
- libSQL and Cloudflare D1 drivers for `@vandra/store-sqlite`.
- A verified conformance badge for stores the project runs itself, beside the self-reported one.
- The on-disk cache of the file store's index, when a static build with many worker processes shows the need.
- A plugin starter in `create-vandra`, with a lint rule that fails the build when a plugin's schema or Studio entry imports its server entry ([section 11](11-packages-and-repository.md)).
- A content security policy for the Studio page, beyond the framing rule it sends today.

Checks against real services:

- Neon and Vercel Postgres with `@vandra/store-postgres`.
- A Vercel starter and deploy docs for modes C and D.
- A real GitHub OAuth app with `@vandra/auth-github`.
- A real S3 bucket and a real R2 bucket with `@vandra/assets-s3`, including signed uploads and reads.
- A real Vercel Blob store, public and private, with `@vandra/assets-vercel-blob`, including direct uploads from the Studio and signed reads.
- A side-by-side trial against a database-based CMS for the same site.
- Usability sessions with new users: the three local steps, the conflict screen, and a screen reader pass by a person. The automated accessibility and keyboard checks are in place.

## After 1.0

Candidates, not commitments: real-time co-editing, editing text in the previewed page itself (click to edit, which opens the field in the Studio, is built), a review and approval workflow on top of comments, field-level permissions, an audit log of sign-ins and administrative actions, saved queries by hash, GraphQL mutations, a Markdown file store (`@vandra/store-markdown`), more first-party stores (object buckets, key-value stores), and clients for other languages.

These were considered and left out of 1.0 on purpose, so nobody should read their absence as an oversight. Patches are keyed and path-based so that a later move to a CRDT for co-editing stays possible. Content files stay JSON because plain Markdown cannot hold the block keys that patches, conflict merging and history rely on. Agents read and write Markdown through `richText: 'markdown'` instead.
