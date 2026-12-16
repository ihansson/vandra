# 13. Open questions and known risks

The design questions are decided, and the decisions are written in the sections they belong to. What is open is either waiting on evidence that only use can give, or a risk that was looked at and accepted.

## Answered by building

These were open when the design was written. Each was settled by a benchmark, a test or the code.

| Question | Answer |
| --- | --- |
| Does inference stay fast at 200 types with localisation, large unions and plugin types? | A full type check of the 200-type benchmark schema and its queries takes about 1.5 seconds on TypeScript 5.9 and 0.4 on TypeScript 7, inside the benchmark's budget ([section 04](04-schema-and-type-inference.md)). That is an upper bound on editor latency. Completion time in an editor has not been measured directly |
| Does the fallback engine handle 10,000 documents within the time and memory targets? | Yes: about 2 milliseconds against a target of 50, and 1.9 kB of index a document ([section 06](06-connectors.md)) |
| Can the store interface stay at three required methods once real connectors are written? | Yes. The SQL stores needed two optional methods, `bind` and `referencing`, and no new required one |
| Are the Portable Text libraries suitable to depend on? | Yes on licence, mixed on stability. See the risks below |

## Needs evidence

| Question | How it gets answered |
| --- | --- |
| Do people understand the three local steps of save, publish and deploy? | Usability sessions with the Studio and a starter. Not yet run |
| Is merging by expected values predictable for editors, or should every conflict be shown? | Usability sessions with the conflict screen. Not yet run |
| Does Markdown round-tripping keep block identity well enough for agents? | Tested in core with written cases, and the docs were first imported through MCP as Markdown. Still to try with real articles and real agents at length |
| How often do teams hit a git merge conflict on `_updatedAt`? | The file store writes `_updatedAt` and `_updatedBy` into each content file, so two branches that edit one document always conflict on that line, and `local:<name>` ids end up in committed content. The alternatives are to derive both for published files, or to ship a merge rule in the starter. Decided after the trial against a file-based CMS ([section 12](12-roadmap.md)), since changing the file format later is a migration |
| Is the GitHub store usable within API rate limits? | A trial of a hosted Studio on the docs site, when `store-github` is built |
| Can drafts be held on a git ref that is not a branch, so that hosts ignore it with no configuration? | A short experiment against the GitHub API and the common hosts, when `store-github` is built. If it works, it replaces the `vandra-drafts` branch |

## Known risks

| Risk | What limits it | Still to do |
| --- | --- | --- |
| **The Portable Text libraries are not settled.** `@portabletext/editor` has had seven major versions since mid 2024, most recent commits to it and all of the Markdown converter's come from one person, and the editor requires React 19. The converter corrupts bold text with white space at its edges | The stored format is Portable Text itself, an open format that does not depend on these libraries, so content survives replacing them. Versions are pinned exact. Imports are confined to `@vandra/core/markdown`, loaded on demand, and the Studio's rich text folder. The white space bug is worked around in core | Report the bug upstream. Read the changelog before every upgrade, since a pinned version gets no fixes by itself |
| **Type checking on TypeScript 5.9 has a fixed cost of about a second**, even for a 20-type schema, so the sub-second goal rests on editors working lazily | The benchmark is part of `pnpm check`, inference is lazy per type, TypeScript 7 is several times faster, and `vandra typegen` can serve as a cache | Measure completion time in an editor. Trim the types if the time grows |
| **A session outlives a change at the provider.** Group or organisation membership is checked at sign-in only, and a session lasts 7 days | One person can be signed out through the login's `signOut` operation, and changing the rules or the secret signs everybody out ([section 08](08-plugins-and-auth.md)) | Raise it in the security review |
| **The connector badge is the package's own word.** A `conformance.json` can be written by hand | The badge says "self-reported" and never "passes" | A verified badge for stores the project runs |
| **A schedule outlives a change to the person who set it.** It keeps the claims they signed in with, and with the file store those claims are written into the content folder | Revoking an API token cancels its waiting schedules. The entry is the plugin's own type, read by nobody else | Look the person up again when the schedule runs, which needs a contract with the auth plugins that does not exist yet |
| **A direct upload's hash is the client's word.** `assets.completeUpload` records the hash the browser announced, and relies on the bucket to enforce the signed checksum header | Amazon S3 enforces it. The package's own tests run against a stand-in | Run the suite against real S3, R2 and MinIO, and name in the README the services known to enforce it |
| **Request signing for S3 is written by hand**, to keep the package free of the AWS SDK | Checked against AWS's worked examples | Name it in the security review, and run it against real S3 and R2 buckets |
| **Local drafts and history live on one machine.** A lost laptop loses unpublished work | Drafts can be committed instead (`drafts: { dir: './content/.drafts' }`), and the docs say so | None |
| **The file store's journal guards against a killed process, not a power cut** | Published copies are renamed into place first and drafts removed last, so a half-finished write leaves extra drafts, never missing content | None |
| **The capability matrix can make the product feel inconsistent** | Unavailable features are absent, never broken. The modes table in [section 10](10-deployment-modes.md) | None |
| **Scope creep into a site builder** | The non-goals in [section 01](01-goals-and-principles.md), and the "can this be a plugin?" rule | None |
| **A name check fails late** | Nothing is published to npm until the checks pass ([section 12](12-roadmap.md)) | The checks, before 1.0 |

## Known limits

Small things that work as designed and are worth knowing.

- Publishing stamps `_updatedAt` and `_updatedBy` with the publisher, so "who last edited" is in history, not on the document.
- Actor ids are in every document (`_updatedBy`), so a query with no `select` returns them to anonymous readers.
- `accept` on an asset field tests the type the uploader declared. It is a convenience for editors, not a security check.
- A translation is marked stale when its source is published after it, even if no text changed ([section 09](09-content-lifecycle.md)).
- Two people typing in the same span of rich text get a conflict, not a merge. Real-time co-editing is a non-goal.
- Basic text search on a file store reads every file. No size threshold hides it yet.
- Deleting an asset document leaves its file in the asset store. `vandra check` lists files nothing points at, and removing them is left to the owner.
- A Studio built with `vandra build` and served by another host gets no security headers from Vandra. The command prints the ones to set.
- The Studio page refuses to be framed by another site, and sends no content security policy beyond that yet: the page carries inline scripts, and plugins bring code of their own.
- Webhooks are not coalesced across operations: two publishes a second apart are two requests.
- The Studio bundle is one chunk of about 810 kB minified, most of it the rich text editor.
