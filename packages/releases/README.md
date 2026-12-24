# @vandracms/releases

A named group of drafts that is previewed together and published together, now or at a set time (spec [section 09](../../spec/09-content-lifecycle.md)). A release is a list of documents whose current drafts it publishes: each document keeps its one draft and is in at most one open release, so nothing about the stores or the document format changes. With [`@vandracms/schedule`](../schedule) a release can also publish at a set time.

```ts
// schema.ts
import { releasesSchema } from '@vandracms/releases/schema'
export default defineSchema({ types: [...], plugins: [releasesSchema()] })

// vandra.config.ts
import { releases } from '@vandracms/releases'
import { schedule } from '@vandracms/schedule' // optional: for a timed publish
export default defineConfig({ schema, store, plugins: [releases(), schedule()] })

// vandra.studio.ts
import { releasesStudio } from '@vandracms/releases/studio'
export default defineStudio({ plugins: [releasesStudio()] })
```

## Operations

| Operation             | Permission                                            | Does                                                                                                  |
| --------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `releases.list`       | `documents.readDrafts`                                | Current releases soonest to publish first, then published and archived ones. `document` finds its one |
| `releases.get`        | `documents.readDrafts`                                | One release, what publishing does to each document, and what you may do with it                       |
| `releases.check`      | `documents.publish` on every document                 | Whether it can be published now: each problem with its document, and referenced drafts it lacks       |
| `releases.create`     | `documents.patch` on each document                    | Start one, with documents or without                                                                  |
| `releases.update`     | `documents.patch`                                     | Change its title or description                                                                       |
| `releases.add`        | `documents.patch` on each document                    | Put documents in it, at most 50 in all. One already in another open release is refused                |
| `releases.remove`     | `documents.patch` on each document                    | Take documents out. Their drafts stay as they are                                                     |
| `releases.preview`    | `documents.preview`                                   | One preview link that shows every draft in it                                                         |
| `releases.publish`    | `documents.publish` on every document                 | Publish them all together, all or nothing                                                             |
| `releases.schedule`   | `documents.publish` on every document, and `schedule` | Publish it at a set time with `@vandracms/schedule`. Refused while it could not be published now      |
| `releases.unschedule` | `documents.publish`                                   | Take the time off                                                                                     |
| `releases.archive`    | `documents.patch`                                     | Give an open one up (its documents keep their drafts) or put a published one away                     |

A document in an open release is published with the release or not at all: `documents.publish` or `schedule.publish` of it alone is refused with a `conflict` whose details name the release (`reason: 'in_release'`) and list its other documents as `publishWith`. A publish that includes every document of the release, by any route, publishes the release.

## Options

| Option | Default    |                      |
| ------ | ---------- | -------------------- |
| `now`  | `Date.now` | The clock, for tests |

`releasesStudio({ types })` limits the action and the badge to those document types.

## Running the package

```sh
pnpm --filter @vandracms/releases test  # the operations against core, with and without @vandracms/schedule
pnpm --filter @vandracms/releases dev   # the Studio with the plugin on an in-memory project as Ada or Ben, http://localhost:5180
pnpm --filter @vandracms/releases e2e   # 15 browser checks, axe in both themes and densities, every word from a catalogue; starts its own server
```

The end-to-end suite in [`e2e/`](../../e2e) also publishes and previews a release of three documents that reference each other in the hosted modes C and D.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **One draft per document, a document in at most one open release.** Approved by Ian on 2026-12-16. A release holds document ids, not versions, so the stores, the testkit and the 1.0 document format are untouched. Versions of one document per release would be a new perspective in every store; it can come after 1.0 if anyone asks.
2. **The guard is on the server, not only in the Studio.** A `before` hook on `documents.publish` and `schedule.publish` refuses one of a release's documents without the rest, so an agent over MCP, the CLI or a script meets the same rule as the Studio. The refusal is a `conflict` with `publishWith`, which the Studio's existing failure banner already turns into "Publish together with …", so the Studio needed no change. A publish that covers the whole release, from anywhere, marks the release published in an `after` hook; that is the one place a release becomes published.
3. **Publishing is one `documents.publish`.** All or nothing comes from core: atomic on a store with transactions, and on one without, the documents that went (`applied` in the error's details) are said in the message and kept on the release with its error.
4. **Scheduling is `@vandracms/schedule`'s, as an optional pairing.** Approved by Ian on 2026-12-16. The release keeps the id of one publish schedule for all its documents and moves it when documents come and go; the schedule runs as the person who set it, with its retries. This package does not depend on `@vandracms/schedule`: it calls the operations by name and offers scheduling only when they exist. A release that could not be published now cannot be scheduled; once scheduled, its drafts can change as any schedule's can, and a failed schedule's error shows on the release. Whether a release is scheduled, and for when, is read from its schedule each time, not from the release's own copy, so a schedule moved, cancelled or dropped with a revoked token never leaves a release waiting for a time nothing will act on.
5. **Published by hand before its time, a release's schedule is cancelled**, so it never publishes drafts made after. At or past the time the publish is taken to be the schedule's own run, which finishes the entry itself.
6. **Who may publish it is who may publish every document in it**, asked per document of `system.permissions`. A release holding a document someone cannot read shows them only how many, and is not theirs to publish or preview. Building one needs `documents.patch` on each document put in or taken out, since putting a document in a release limits how it can be published. Changing what a scheduled release holds also needs `documents.publish` on everything left in it, since that moves the schedule. A document that is gone can be taken out by anyone who may edit releases.
7. **One preview link for the whole release** comes from core: `documents.preview` with `with`, the one addition this package needed. The link opens the page of the document named, or of the first with a page, and reads every draft in the release.
8. **Releases are not content.** They are `releases.release` documents written straight to the store as the plugin, as comment threads are: never drafts, no history, closed to `documents.*` by the plugin's access rule. Operations write through their context, so `committed` hooks and webhooks hear of them; hooks write to the store. `vandra export` keeps them, since a release in progress is work worth moving with the content.
9. **Limits**: 50 documents to a release, what one schedule and one preview link take; a title of 200 characters and a description of 2,000.
10. **The rail icon is the plugin's own**, a stack of sheets drawn as `@vandracms/ui`'s icons are, since the Studio already uses `Inbox` on its rail.
