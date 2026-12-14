# @vandra/store-fs

The file system document store (spec section 06): one JSON file per document, published content in a folder you commit, and drafts as local working copies in a folder git ignores.

```ts
// vandra.config.ts
import { fsStore } from '@vandra/store-fs'

export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
})
```

```
my-site/
  content/                    # published documents, committed
    post/
      hello-world.json
    person/
      ada-lovelace.json
  .vandra/                    # ignored by git
    drafts/
      post/
        hello-world.json      # unpublished changes to an existing post
        second-post.json      # a post that has never been published
    store.lock                # present only while a write is in progress
```

The folder is the type and the file name is the id. Files are pretty-printed JSON with sorted keys and a final newline, so git diffs are readable.

## Options

| Option          | Default                        | Meaning                                                                                                                                                    |
| --------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dir`           | required                       | The folder of published documents                                                                                                                          |
| `drafts`        | `{ dir: '<stateDir>/drafts' }` | `{ dir }` puts drafts elsewhere, for example `./content/.drafts` to share them through git. `false` turns the draft step off, so every write goes to `dir` |
| `stateDir`      | `.vandra` beside `dir`         | Where drafts and the lock file live                                                                                                                        |
| `watch`         | `true`                         | Watch the folders for changes made outside the store. Turn it off for one-shot work such as a build                                                        |
| `lockTimeoutMs` | `10000`                        | How long a write waits for another process to finish                                                                                                       |

Beyond the store interface, the store has `contentDir`, `draftsDir`, `count()` (how many published copies and drafts are on disk, for the "drafts waiting to be published" notice) and `check()` (every problem with the folders, without throwing, for `vandra check`).

## Capabilities

| Capability          | Meaning                                   | Supported                   |
| ------------------- | ----------------------------------------- | --------------------------- |
| `query`             | Filters, sorts and pages inside the store | No                          |
| `transactions`      | Multi-document writes are atomic          | Yes                         |
| `drafts`            | Separate draft and published copies       | Yes, unless `drafts: false` |
| `history`           | Revision history                          | No                          |
| `search`            | Full text search                          | No                          |
| `watch`             | Change notifications                      | Yes, unless `watch: false`  |
| `version`           | Cheap version token                       | Yes, unless `watch: false`  |
| `concurrentWriters` | Safe to write from several processes      | No                          |

Queries are answered by core's engine over its lean index. The benchmark in `benchmarks/store-fs` has the numbers for 10,000 documents.

The store passes `@vandra/connector-testkit` in four set-ups: the default, without drafts, without watching, and with drafts inside the content folder.

## One server, one machine

This store is for one machine. A write takes `.vandra/store.lock` for as long as it runs, so the processes of one local project (the Studio, an agent over MCP, a script) take turns. That does not make it safe on a network drive or behind several server instances. For those, use a database store or the GitHub store.

## The id collision check

Ids are unique across all types, because a reference stores only the id. Files can be edited outside Vandra, so `content/post/about.json` and `content/page/about.json` can appear through a hand edit or a merge. When that happens every read and write fails with a `conflict` error that names both files, until one is renamed. `check()` reports the same thing without throwing.

## Choices made where the spec was silent

All of these are open to change.

1. **`_rev` is not written to the file.** It is the first 16 hex characters of the SHA-256 of the file's bytes. A hand edit, a `git pull` or a merge therefore changes the revision like any other write, and revisions never cause merge conflicts. Reformatting a file changes its revision too. A `_rev` typed into a file is ignored.
2. **`_id` and `_type` are written to the file** although the path already says them, so a file still describes itself when it is copied elsewhere. A file that leaves them out gets them from its path. A file that disagrees with its path is an error.
3. **A hand-written file may leave out the other system fields.** `_createdAt` and `_updatedAt` come from the file's times and `_updatedBy` is `file`. They are filled in when read, not written back.
4. **`.vandra` sits beside the content folder**, not in the working directory, so the store behaves the same wherever the process was started. `stateDir` moves it.
5. **The folder name is the type name as written in the schema**, including dots and capitals (`vandra.asset`, `blogPost`). Two types that differ only by case would share a folder on macOS and Windows. The store does not check for that, since it never sees the schema.
6. **`transactions` is declared**, which the spec's table does not list for this store. A write is worked out in memory first, so a failed condition (`already_exists`, `not_found`, a stale `ifRev`) applies nothing. The files are then written under temporary names, renamed into place and, if that fails part way, put back. A process killed between two renames can still leave half a write. A journal would close that gap and is not built.
7. **The lock is taken for each write, not for the life of the process.** The spec says the store "takes a lock file". Holding it for the whole process would stop the Studio and an agent from working on one project at the same time, which is the normal local set-up. Every write reads the current files under the lock and never trusts memory, so `ifRev` holds across processes. A lock whose process is gone, or that is older than 30 seconds, is taken over.
8. **`concurrentWriters` stays off** even so, because the lock means nothing across machines.
9. **`history` is off.** The spec's table says "history through git when present". The store never commits, so git knows nothing of a write until the developer commits it, and nothing at all of drafts in the default set-up, which are ignored by git. The interface asks for an entry for every write, which git cannot give. See "History and Markdown merges" below.
10. **Strictness about stray files.** Files that do not end in `.json`, files and folders that start with a dot, folders inside a type folder and folders whose name is not a type name are ignored. A `.json` file whose name is not a valid id, such as `Hello World.json`, stops reads like a collision does, because silently skipping a page is worse than a clear error.
11. **A file that is not valid JSON fails the read that touches it**, naming the file. That includes listing everything, so a file with merge conflict markers stops the index from building. The spec's "reads never fail" is about documents that no longer match the schema, and those are still returned.
12. **A draft and a published copy of one id must be of one type.** Files that disagree are reported like a collision, and a write that would cause it is refused.
13. **Watching.** File events are gathered for 25 ms and compared with the last state the store knows, so the store's own writes are reported once, straight away, and a repeated event for one change is dropped. When whole folders move, as on a branch switch, the folders are listed again and the difference is reported. If the system refuses to watch, the store keeps working and lists the folders again on every read, but changes made outside it are no longer reported.
14. **Watching creates the content and drafts folders** if they are missing, since a folder that does not exist cannot be watched. The watchers do not keep the process alive.
15. **`version` exists only while watching**, since without it the store cannot know of outside changes. The token is a counter with a prefix that is new for each process, so it is not stable across restarts.
16. **Without watching, the store trusts nothing it learnt earlier.** `list` lists the folders again each time, and a `get` that finds nothing looks on disk before answering.
17. **The store keeps no documents in memory**, only which type folder each id is in. The index that queries run on is core's.
18. **Empty type folders are left in place** after their last document is deleted. Git does not track them.
19. **The on-disk cache in `.vandra/cache` is not built.** The benchmark chose its format, one JSON file, and found that start-up at 10,000 documents does not need it yet. See `benchmarks/store-fs/README.md`.

## History and Markdown merges

A Markdown write against an older revision is merged using the store's history, and is a conflict on a store without history. On this store it is therefore a conflict.

Git cannot fill the gap. Markdown writes go to drafts, drafts are in a folder git ignores, and a draft changes many times between commits even when a project chooses to commit them. Git could supply the published copy a draft was started from, when that copy was committed, because the revision is a hash of the file's bytes and so can be matched against the file at each commit. That covers the first edit of a draft and nothing after it.

What would work is a small log of recent revisions kept by the store itself in `.vandra/history`, written on every write and trimmed by age or count. It would let the store declare `history` honestly and make Markdown merges work locally. It is not built here and is the suggested next step for this package.
