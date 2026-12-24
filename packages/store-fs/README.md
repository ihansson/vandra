# @vandracms/store-fs

The file system document store (spec section 06): one JSON file per document, published content in a folder you commit, and drafts as local working copies in a folder git ignores.

```ts
// vandra.config.ts
import { fsStore } from '@vandracms/store-fs'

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
    history/
      hello-world.jsonl       # the recent revisions of one document
    stamps.json               # who changed each document last, and when
    store.lock                # present only while a write is in progress
    store.journal             # present only while a write to several files is in progress
```

The folder is the type and the file name is the id. Files are pretty-printed JSON with sorted keys and a final newline, so git diffs are readable.

## Options

| Option          | Default                        | Meaning                                                                                                                                                    |
| --------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dir`           | required                       | The folder of published documents                                                                                                                          |
| `drafts`        | `{ dir: '<stateDir>/drafts' }` | `{ dir }` puts drafts elsewhere, for example `./content/.drafts` to share them through git. `false` turns the draft step off, so every write goes to `dir` |
| `stateDir`      | `.vandra` beside `dir`         | Where drafts, the revision log and the lock file live                                                                                                      |
| `history`       | `{ keep: 100, days: 30 }`      | How much the revision log keeps, see "History" below. `false` keeps none and turns the `history` capability off                                            |
| `watch`         | `true`                         | Watch the folders for changes made outside the store. Turn it off for one-shot work such as a build                                                        |
| `lockTimeoutMs` | `10000`                        | How long a write waits for another process to finish                                                                                                       |

Beyond the store interface, the store has `contentDir`, `draftsDir`, `count()` (how many published copies and drafts are on disk, for the "drafts waiting to be published" notice) `check()` (every problem with the folders, without throwing, for `vandra check`) and `upgrade()` (moves `_updatedAt` and `_updatedBy` out of files written by earlier versions, for `vandra migrate`, see decision 21).

## Capabilities

| Capability          | Meaning                                   | Supported                    |
| ------------------- | ----------------------------------------- | ---------------------------- |
| `query`             | Filters, sorts and pages inside the store | No                           |
| `transactions`      | Multi-document writes are atomic          | Yes, see decision 6          |
| `drafts`            | Separate draft and published copies       | Yes, unless `drafts: false`  |
| `history`           | Revision history                          | Yes, unless `history: false` |
| `search`            | Full text search                          | No                           |
| `watch`             | Change notifications                      | Yes, unless `watch: false`   |
| `version`           | Cheap version token                       | Yes, unless `watch: false`   |
| `concurrentWriters` | Safe to write from several processes      | No                           |
| `aggregate`         | Groups and counts inside the store        | No                           |

Queries are answered by core's engine over its lean index. The benchmark in `benchmarks/store-fs` has the numbers for 10,000 documents.

The store passes `@vandracms/connector-testkit` in four set-ups: the default, without drafts, without watching, and with drafts inside the content folder.

## One server, one machine

This store is for one machine. A write takes `.vandra/store.lock` for as long as it runs, so the processes of one local project (the Studio, an agent over MCP, a script) take turns. The lock is never taken from a process that is still running, however long its write takes. That does not make it safe on a network drive or behind several server instances. For those, use a database store.

## The id collision check

Ids are unique across all types, because a reference stores only the id. Files can be edited outside Vandra, so `content/post/about.json` and `content/page/about.json` can appear through a hand edit or a merge. When that happens every read and write fails with a `conflict` error that names both files, until one is renamed. `check()` reports the same thing without throwing.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md) and [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **`_rev` is not written to the file.** It is the first 16 hex characters of the SHA-256 of the document's JSON in canonical form: sorted keys, no white space, `_rev` left out. A hand edit, a `git pull` or a merge that changes the content therefore changes the revision like any other write, and revisions never cause merge conflicts. Running a formatter over the folder, or git converting line endings on Windows, does not change it, so a draft's `_baseRev` written on one machine matches the published file checked out on another. A `_rev` typed into a file is ignored. A file that is not valid JSON has no content to hash, so its bytes stand in.
2. **`_id` and `_type` are written to the file** although the path already says them, so a file still describes itself when it is copied elsewhere. A file that leaves them out gets them from its path. A file that disagrees with its path is an error.
3. **A hand-written file may leave out the other system fields.** `_createdAt` and `_updatedAt` come from the file's times and `_updatedBy` is `file`. They are filled in when read, not written back. See decision 20 for where the store keeps them for the files it writes.
4. **`.vandra` sits beside the content folder**, not in the working directory, so the store behaves the same wherever the process was started. `stateDir` moves it.
5. **The folder name is the type name as written in the schema**, including dots and capitals (`vandra.asset`, `blogPost`). Two types that differ only by case would share a folder on macOS and Windows. The store does not check for that, since it never sees the schema.
6. **`transactions` is declared**, which the spec's table does not list for this store. A write is worked out in memory first, so a failed condition (`already_exists`, `not_found`, a stale `ifRev`) applies nothing. The files are then written under temporary names, renamed into place and, if that fails part way, put back. A write that touches more than one file first notes itself in `.vandra/store.journal` and removes the note when the last file is in place. A note that is still there was left by a process that died part way. The next process to take the lock, for a write or because it found the note when listing the folders, finishes that write before doing anything else, so a kill leaves a whole write or none. The journal guards against a process that dies, not against a power cut: nothing is forced to the disk.
7. **The lock is taken for each write, not for the life of the process.** The spec says the store "takes a lock file". Holding it for the whole process would stop the Studio and an agent from working on one project at the same time, which is the normal local set-up. Every write reads the current files under the lock and never trusts memory, so `ifRev` holds across processes. A lock is taken over only when it was left behind. On the same machine that means its process is gone: while the process runs the lock is its own, whether the write is slow or the laptop slept in the middle of it. Age counts only where the process cannot be asked for, which is a lock written from another machine or one that does not say who holds it. Such a lock is taken over after 30 seconds without a sign of life, and a held lock refreshes its time every 5 seconds. If a dead process's number has been given to a new process, the write gives up after `lockTimeoutMs` with an error that names the lock file to delete.
8. **`concurrentWriters` stays off** even so, because the lock means nothing across machines.
9. **History is a local revision log, not git.** The spec's table says "history through git when present". The store never commits, so git knows nothing of a write until the developer commits it, and nothing at all of drafts in the default set-up, which are ignored by git. The interface asks for an entry for every write, which git cannot give. So the store keeps its own log in `.vandra/history`. See "History" below.
10. **Strictness about stray files.** Files that do not end in `.json`, files and folders that start with a dot, folders inside a type folder and folders whose name is not a type name are ignored. A `.json` file whose name is not a valid id, such as `Hello World.json`, stops reads like a collision does, because silently skipping a page is worse than a clear error.
11. **A file that is not valid JSON fails the read that touches it**, naming the file. That includes listing everything, so a file with merge conflict markers stops the index from building. The spec's "reads never fail" is about documents that no longer match the schema, and those are still returned.
12. **A draft and a published copy of one id must be of one type.** Files that disagree are reported like a collision, and a write that would cause it is refused.
13. **Watching.** File events are gathered for 25 ms and compared with the last state the store knows, so the store's own writes are reported once, straight away, and a repeated event for one change is dropped. When whole folders move, as on a branch switch, the folders are listed again and the difference is reported. If the system refuses to watch, the store keeps working and lists the folders again on every read, but changes made outside it are no longer reported.
14. **Watching creates the content and drafts folders** if they are missing, since a folder that does not exist cannot be watched. The watchers do not keep the process alive, so a build or a one-off script that reads through a watching store exits when it is done, and no config needs to turn watching off for it. A test holds the store to this.
15. **`version` exists only while watching**, since without it the store cannot know of outside changes. The token is a counter with a prefix that is new for each process, so it is not stable across restarts.
16. **Without watching, the store trusts nothing it learnt earlier.** `list` lists the folders again each time, and a `get` that finds nothing looks on disk before answering.
17. **The store keeps no documents in memory**, only which type folder each id is in. The index that queries run on is core's.
18. **Empty type folders are left in place** after their last document is deleted. Git does not track them.
19. **The on-disk cache in `.vandra/cache` is not built.** The benchmark chose its format, one JSON file, and found that start-up at 10,000 documents does not need it yet. See `benchmarks/store-fs/README.md`.
20. **`_updatedAt` and `_updatedBy` are kept beside the files, not in them** (spec section 06). In the file they change on every save, so two git branches that edit one document always conflicted on those lines, and `local:<name>` ids ended up in committed content. The store keeps them in `.vandra/stamps.json`: one record per copy with the revision it was written for, the time and the actor. A record is believed only while the file still has that revision, so a hand edit or a `git pull` falls back to decision 3 instead of showing an older writer. The record is written after the files, like the log, and a record that cannot be written does not fail the write. `_rev` is the hash of what is in the file, so a save that changes only the stamps keeps its revision; it still updates the record and is reported as a change. `_createdAt` stays in the file, since it never changes.
21. **Files written before decision 20 still read as they are**, with the stamps they hold. Any write rewrites a file without them. `upgrade()` rewrites all of them at once, and `vandra migrate` calls it before running migrations (`--dry-run` lists the files). A draft whose `_baseRev` names the published copy's old revision is pointed at the new one, as a content migration does, so publishing it is not taken for a conflict. Drafts are rewritten before published copies, so a run cut short is finished by the next.
22. **`upgrade()` writes history** for every copy it rewrites, as the operation `store.upgrade` by `system:upgrade`. Without it the next write took each upgraded copy for an outside edit and recorded it as `external`, by the editor and at the time the old file held.
23. **A dry run of `upgrade()` takes no lock and writes nothing**, not even the `.vandra` folder, so `vandra check` and `vandra migrate --status`, which use it to say that old files are waiting, work on a checkout that cannot be written to.

## History

Every write adds a line to `.vandra/history/<id>.jsonl`: the revision, the actor, the time, the operation, the patch when core passed one, and the document as it was written. This is what `documents.history` and `documents.restore` read, so a discarded draft, a deleted document that was never published and a bad edit can all be brought back. It is also what a Markdown write against an older revision is merged with, so an agent and a person can edit different parts of one article without the agent having to read it again.

- **It is local, like drafts.** `.vandra` is ignored by git, so the log does not travel with the repository. A fresh clone starts with none. Git remains the history of what was committed.
- **Changes made outside the store are recorded when the store next writes over them.** Before a write replaces or removes a copy the log has no record of (a hand edit, a file that came with `git pull`, a file from before the log existed), that copy is recorded first, with the operation `external`. The log therefore always holds what a write replaced. A change made outside the store and then changed again outside it is not seen.
- **A delete is recorded under the revision it removed**, with no content. The content is in the entry before it.
- **What is kept.** The newest 100 revisions of each document, and of older ones the last of each hour for 30 days. `history: { keep, days }` changes both. A log is trimmed once it is 32 lines over, not on every write. The log of a document that no longer exists is removed 30 days after its last entry.
- **The log follows the write.** It is written once the files are in place, and a log that cannot be written does not fail the write. A process killed between the two leaves a write with no entry, which the next write records as `external`.
- **Size.** Each line holds a whole document, so a 20 kB article keeps about 2 MB of recent revisions. A write of one document takes about half as long again with the log on (0.9 ms against 0.6 ms in the benchmark), since each document gets a second file. `history: false` turns the log and the capability off.
