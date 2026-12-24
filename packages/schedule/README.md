# @vandracms/schedule

Scheduled publishing (spec [section 09](../../spec/09-content-lifecycle.md)): publish a document's draft, or take its published copy down, at a time someone picked. A static site has no clock, so the work is done by one operation, `schedule.run`, which the server calls on a timer of its own and any cron can call where the server does not keep running.

```ts
// schema.ts
import { scheduleSchema } from '@vandracms/schedule/schema'
export default defineSchema({ types: [...], plugins: [scheduleSchema()] })

// vandra.config.ts
import { schedule } from '@vandracms/schedule'
export default defineConfig({ schema, store, plugins: [schedule()] })

// vandra.studio.ts
import { scheduleStudio } from '@vandracms/schedule/studio'
export default defineStudio({ plugins: [scheduleStudio()] })
```

## Operations

| Operation            | Permission                                            | Does                                                                                   |
| -------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `schedule.publish`   | `documents.publish`                                   | Publish these documents together at a time. Answers whether publishing would work now  |
| `schedule.unpublish` | `documents.unpublish`                                 | Unpublish these documents at a time                                                    |
| `schedule.list`      | `documents.readDrafts`                                | Waiting schedules soonest first, then done and failed ones, for documents you can read |
| `schedule.cancel`    | `documents.readDrafts`, and the schedule's own action | Cancel a waiting schedule, or remove a finished one from the list                      |
| `schedule.run`       | `schedule.run`                                        | Carry out what is due, and prune old finished schedules                                |

Pass `id` to `schedule.publish` or `schedule.unpublish` to move a waiting schedule. A second waiting schedule of one kind for a document is refused with `conflict`, naming the first.

## Running it on a schedule

A server that keeps running (`vandra start`, `vandra dev`, a container) needs nothing more: the plugin sets a timer for the next waiting schedule, and when the server starts it runs what came due while it was stopped. On a serverless host, call `schedule.run` from a cron with a token that holds `schedule.run`, such as every five minutes:

```yaml
# .github/workflows/schedule.yml
on:
  schedule: [{ cron: "*/5 * * * *" }]
jobs:
  run:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - run: >
          curl -fsS -X POST "$VANDRA_URL/v1/op/schedule.run"
          -H "authorization: Bearer $VANDRA_TOKEN" -H 'content-type: application/json' -d '{}'
        env:
          VANDRA_URL: ${{ secrets.VANDRA_URL }}
          VANDRA_TOKEN: ${{ secrets.VANDRA_SCHEDULE_TOKEN }}
```

A cron run is as late as its schedule: every five minutes means a publish set for 9:00 happens by 9:05. GitHub runs scheduled workflows late when it is busy.

## Options

| Option        | Default      |                                                        |
| ------------- | ------------ | ------------------------------------------------------ |
| `timer`       | `true`       | Run what is due on a timer in this process             |
| `retryDelays` | `[1, 5, 30]` | Minutes before each retry after an error that may pass |
| `keepDays`    | `30`         | Days to keep done and failed schedules                 |
| `onError`     | none         | Called with each failure                               |

## Running the package

```sh
pnpm --filter @vandracms/schedule test  # the operations against core
pnpm --filter @vandracms/schedule dev   # the Studio with the plugin on an in-memory project, http://localhost:5178
pnpm --filter @vandracms/schedule e2e   # 6 browser checks on the same project; starts its own server
```

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **A schedule runs as the person who set it**, through the whole operation pipeline, so history names them and hooks and webhooks fire as for a publish by hand. The plugin keeps the actor as their request carried it (id, kind, name, claims). Access rules are applied on the day it runs, so a role plugin that finds roles by id refuses someone who lost the right meanwhile. Claims from a sign-in are as they were when the schedule was set; cancelling the schedule is the remedy.
2. **Who may do it now may schedule it.** `schedule.publish` needs `documents.publish` and `schedule.unpublish` needs `documents.unpublish`, so roles need no new grant, and each document is checked through `system.permissions`, which applies the write rules too. Only `schedule.run` has a permission of its own, for a cron's token.
3. **The draft is published as it is when the schedule runs**, not frozen when it is set. Editors expect to keep fixing a page until it goes out, and the store has no copy of a draft to freeze. Setting a schedule runs the publish as a dry run and answers `ready`, `problem` and `publishWith`, so the Studio can warn.
4. **Schedules live in the site's store, always**: there is no memory option, since a schedule must outlive the process that took it. They are written straight to the store, as the webhooks outbox is, so they make no history and fire no hooks. Every read lists the type; done and failed ones are pruned after `keepDays`, which keeps that small.
5. **One waiting schedule per document and action.** A publish and an unpublish may wait side by side (on for a week). A second of one kind is a `conflict` that names the first, which is moved by its id, so a document never has two publish times to reconcile.
6. **A run claims each schedule over its revision** before carrying it out, with a five-minute lease, so two runs at once (a timer and a cron, two server instances) carry each out once. Due schedules run one at a time in time order.
7. **Errors the same call would meet again fail at once** (`validation`, `conflict`, `forbidden`, `not_found` and the like); anything else is retried after 1, 5 and 30 minutes, then fails. A failure keeps its message and code for the Studio.
8. **Unpublishing a document already down, or deleted, is done, not failed**; so is publishing one with no draft. The outcome the person asked for holds.
9. **The timer never waits longer than an hour** before it looks again, so a clock change or a laptop asleep is noticed, and it is `unref`ed so it never keeps a process alive. When the store cannot be read it tries again in a minute.
10. **Times are UTC in storage and the person's time zone in the Studio.** The dialog says which zone it uses. A time must be in the future and at most five years ahead.
11. **The Studio half adds an action, a badge and a tool** through the plugin contract, never importing `@vandracms/studio`: "Schedule…" in the More menu (offered only to who may publish the document), "Publishes Thu 17 Dec, 09:00" in the header, and a "Scheduled" screen on the rail for anyone who reads drafts. The dialog offers Unpublish only when the person may unpublish and the document is live or about to be, and starts on Unpublish for a live document with nothing to publish.
12. **Its words are a catalogue** (`SCHEDULE_ENGLISH`, keys `schedule.*`), given to the Studio as the plugin's `strings`; dates come from the Studio's locale.
13. **Revoking an API token cancels the schedules it left waiting.** A schedule runs with the claims of whoever set it. The plugin hears `authToken.revoke` through an `after` hook and removes that token's waiting entries. It does not depend on `@vandracms/auth-token`: it knows the operation's name and that a token's actor id is `token:<id>`. A person who loses a role is not seen from here, and their schedules run with the claims they had.
