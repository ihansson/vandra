# 06. Connectors

A connector is a package that implements one small interface and declares which optional capabilities it supports. There are two connector kinds: document stores and asset stores.

## Store interface

Three methods are required. Everything else is optional and declared.

```ts
export interface DocumentStore {
  readonly name: string
  readonly apiVersion: 1
  readonly capabilities: StoreCapabilities

  // required
  get(ids: string[], opts?: ReadOptions): Promise<Array<StoredDocument | null>>
  list(type: string | null, opts?: ReadOptions): AsyncIterable<StoredDocument>
  write(mutations: Mutation[], opts?: WriteOptions): Promise<WriteResult>

  // optional, gated by capabilities
  query?(q: Query): Promise<QueryResult | Unsupported>
  history?(id: string): AsyncIterable<HistoryEntry>
  search?(term: string, opts: SearchOptions): Promise<SearchResult>
  watch?(onChange: (ids: string[]) => void): Unsubscribe
  version?(): Promise<string>          // cheap token that changes on any write
  referencing?(id: string, opts?: ReadOptions): Promise<StoredDocument[]>  // no capability: documents holding a reference to id
  bind?(context: { schema }): void     // no capability: core passes the schema before any query
}

type Mutation =
  | { op: 'create'; doc: StoredDocument; perspective: Perspective }
  | { op: 'replace'; doc: StoredDocument; perspective: Perspective; ifRev?: string }
  | { op: 'delete'; id: string; perspective: Perspective; ifRev?: string }
```

Points that keep the interface small:

- A store deals in whole documents. Field-level patches, conflict detection, validation and access rules are all applied by core, which then issues a `replace` with `ifRev`. A store never needs to understand the schema or a patch.
- `ReadOptions` and each mutation carry the perspective (`published` or `draft`) for stores that declare drafts.
- In the draft perspective a pushed-down filter may carry `_status` (`draft` or `published`) at its top level. It is not a stored field: it keeps the documents that have, or do not have, a draft copy. A store that cannot apply it answers `Unsupported`.
- A query with `aggregate` ([section 05](05-queries.md#aggregates)) reaches `query` only when the store declares `aggregate`. The store answers with `groups`, the rows already ordered and paged, and an empty `documents`, or with `Unsupported`. A store with `query` but without `aggregate` is asked for the matching documents instead, and core groups them. `aggregate` is optional in `StoreCapabilities`, so a store written before it needs no change.
- `query` may return `Unsupported` for a specific query it cannot translate. Core then answers that query with its own engine. A SQL store can therefore ship with partial pushdown and improve over time.
- Access filters and locale rules arrive already merged into the query, so a store that can execute the query enforces them for free.
- A store that translates queries can ask for the schema by implementing `bind`. It must still work without the call, answering `Unsupported` where it cannot tell what a filter means. Core only names types the filter fits, and keeps for itself a list with `includeFallback` on a document-localised type when the caller's read rule is a filter.
- A store that keeps reference edges implements `referencing`, and core then guards deletes and answers `documents.usedBy` from it instead of from its own index.
- `apiVersion` lets the store interface evolve without breaking community connectors silently.

## Capabilities and fallbacks

| Capability | When the store lacks it |
| --- | --- |
| `query` (filter, sort and page inside the store) | Core evaluates the query itself over an index it builds from `list` |
| `transactions` (multi-document atomic writes) | Core applies mutations in order and reports partial failure. Bulk operations warn |
| `drafts` (separate draft and published copies) | Publish workflow is off. Every write is live and must pass complete validation |
| `history` | History view and restore are hidden |
| `search` | Core offers a basic text match over its index. No size threshold hides it yet ([section 13](13-open-questions.md)) |
| `watch` (change notifications) | Studio looks again when its window gets focus. The change feed and live preview hear only of writes made through the same server ([section 09](09-content-lifecycle.md)) |
| `version` | `ETag` values are computed from results instead of short-circuiting |
| `concurrentWriters` | The store must be run as a single writing process. See below |
| `aggregate` (group and count inside the store, optional) | Core groups the documents `query` or its index returns |

Conflict handling does not appear in this table because it needs nothing from the store beyond `ifRev`. See [section 09](09-content-lifecycle.md).

The capability set is exposed through the `system.capabilities` operation. The Studio reads it to hide unavailable features, and agents read it to know what they can ask for.

### The fallback query engine

The fallback engine is what makes a file store fully queryable.

- It indexes only what queries filter, sort and join on: scalar fields, reference edges, locale and the location of each document. Rich text and other large values are not held in memory. They are loaded when a query selects them and kept in a bounded cache.
- The index is built once per process and kept current through `watch` or core's own writes.
- It may be saved to a disposable, ignored cache folder (`.vandra/cache`) so that a static build with many worker processes does not rebuild it in each one. The format is chosen, one JSON file, but the cache is not built: at 10,000 documents start-up does not need it yet.

The design target was a filtered, sorted query in under 50 milliseconds on 10,000 documents, with index memory proportional to the number of documents and not to their size. Measured by the file store benchmark (`benchmarks/store-fs`, 10,000 documents, 74 MB on disk): the query takes about 2 milliseconds after warm-up, the index takes 1.9 kB a document, and building it takes under a second. Basic text search is the one query that does not scale, since it reads every file: about 0.4 seconds for 8,000 posts.

### Single-writer stores

A process cannot detect its siblings, so Vandra does not claim to. Stores without `concurrentWriters` protect themselves where they can: `store-fs` takes a lock file and `store-sqlite` relies on the database's own write lock. Their documentation states plainly that they are for one server instance, and the deployment guide repeats it.

## First-party stores

| Package | Stores documents in | Notable capabilities | Status |
| --- | --- | --- | --- |
| `@vandra/store-memory` | Process memory | All. Used for tests and as the reference implementation | Built |
| `@vandra/store-fs` | JSON files on disk, one per document | Transactions, drafts, watch, version, history through a local revision log | Built |
| `@vandra/store-sqlite` | SQLite, through Node's built-in `node:sqlite` | Query, transactions, drafts, history, search, version | Built. libSQL and Cloudflare D1 drivers are not written |
| `@vandra/store-postgres` | Postgres | The same, plus concurrent writers | Built |
| `@vandra/store-github` | A GitHub repository through its API | Transactions, drafts, history, version, concurrent writers | Designed, not built |

### The file store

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
    stamps.json               # who changed each document last, and when
    cache/
```

- Files are pretty-printed JSON with stable key order, so git diffs are readable and merges are usually clean.
- **Drafts are local working copies.** By default they live in `.vandra/drafts`, which is ignored by git. Publishing writes the document into `content/` and removes the draft. Committing and pushing then deploys it. A draft is never deployed by accident and never appears in git history.
- **History is a local revision log** in `.vandra/history`, also ignored by git. Every write is recorded there, which gives local drafts an undo and lets a Markdown write against an older revision be merged. The store never commits, so git cannot serve as its history.
- `_rev` is not written to the file. It is a hash of the document's canonical JSON, so reformatting a file or converting its line endings does not change it.
- **`_updatedAt` and `_updatedBy` are not written to the file either.** They change on every save, so in the file two git branches that edit one document would always conflict on them, and local actor ids would end up in committed content. The store keeps them in `.vandra/stamps.json`, each against the revision it was written for. A file whose revision no longer matches its record, because it was edited by hand, pulled or freshly cloned, gets them from the file instead: `_updatedAt` is the file's modification time and `_updatedBy` is `file`. A file that still holds them, as files written by earlier versions do, is read as it is, and `vandra migrate` moves them out.
- `_createdAt` stays in the file. It never changes after a document is created, so it cannot conflict.
- A write to several files is noted in a journal first, so a process killed part way leaves a write that the next one finishes.
- A team that wants to share drafts through git sets `drafts: { dir: './content/.drafts' }`, which commits them. A project that wants no draft step at all sets `drafts: false`, after which every save writes straight to `content/` and git branches play the role of drafts.
- The Studio, `vandra dev` and `vandra check` all report how many drafts are waiting to be published, so nobody pushes and wonders why a page is missing.
- Editing a file in `content/` by hand or with an agent is a direct edit of published content. `vandra check` validates it at the complete level.

### The GitHub store

This store is designed and not built. It is not on the way to 1.0 ([section 12](12-roadmap.md)). The design is kept here because the rest of the spec is shaped to allow it.

`store-github` reads and writes the same `content/` layout in a repository, through the GitHub API, with no local disk.

- **Writes use the Git Data API**: create blobs, create a tree, create a commit, then move the branch only if it has not moved since. One operation is one commit however many documents it touches, which gives real transactions and concurrent writers. If the branch moved, the store rebuilds the commit on the new head and retries.
- **Drafts live on one separate branch**, `vandra-drafts` by default, which holds only draft documents and unpublished assets. Saving a draft commits there and never touches the production branch, so it does not trigger a production build or clutter the main history. Listing every draft is a single tree read. Publishing is one commit to the production branch.
- **Reads are served from a copy of the content tree keyed by the head commit.** The store checks the branch head (one cheap call, at most once every few seconds) and refetches only when it has changed, using one recursive tree read plus the blobs that changed. An optional cache adapter (any key-value store) lets cold starts on serverless hosts reuse the copy.
- The actor becomes the commit author and the operation name goes in the commit message.

Two caveats are stated in the store's own documentation. The GitHub API is rate limited, so this store suits editorial teams, not high-volume writes. And hosts that build a preview for every branch need the drafts branch excluded. The setup guide gives the setting for the common hosts.

### SQL stores

`store-sqlite` and `store-postgres` share one internal implementation and differ only in dialect. They use four tables, created by the connector on first run:

| Table | Columns |
| --- | --- |
| `documents` | id, perspective, type, locale, translation key, rev, a JSON column, timestamps. Primary key (id, perspective). Indexed on (translation key, locale) |
| `refs` | from id, from perspective, field path, to id |
| `history` | id, perspective, rev, actor, time, operation, and the whole document at that revision, which restore needs |
| `meta` | The layout number and the counter behind the version token |

SQLite adds an FTS5 table for search, and Postgres a `tsvector` column.

- **Nothing is translated loosely.** Each test is typed in SQL the way the fallback engine types it in JavaScript, so a document left over from an older schema filters and orders the same in SQL as in the engine.
- **Search matches whole words by prefix, with no stemming and no stop words**, the same in both SQL stores and in every language. Core's basic search matches by substring, so the two differ for a term in the middle of a word.
- **Postgres keeps documents as `jsonb`, uses `pg` as its driver, and gives `id` and `type` the `C` collation**, so ordering by id is by code point as in every other store.
- **Aggregates are one `GROUP BY`.** A key or a figure reads a value only when it has the field's JSON type, as in core. Sums and averages are computed in double precision (`TOTAL` in SQLite, `float8` in Postgres), so a sum of fractions can differ from core's in the last digits. Counts, sums of whole numbers, least and greatest agree exactly.
- **History is thinned** as [section 09](09-content-lifecycle.md) describes: the newest 100 revisions of each document, then one an hour for 30 days, unless the `history` option says otherwise.

`refs` records the perspective of the referring document, so a draft that changes its author does not disturb reverse lookups or delete protection for the published copy. User schema changes never alter tables. Field indexes for faster filtering are an optional optimisation the connector derives from the schema manifest.

## Asset stores

```ts
export interface AssetStore {
  readonly name: string
  readonly capabilities: { signedUpload?: boolean; signedRead?: boolean; staging?: boolean }
  put(key: string, body: ReadableStream | Uint8Array, meta: AssetMeta): Promise<void>
  get(key: string): Promise<ReadableStream | null>
  delete(key: string): Promise<void>
  url(key: string, opts?: { expiresIn?: number }): Promise<string>
  signedUploadUrl?(key: string, meta: AssetMeta): Promise<SignedUpload>   // direct browser upload: { url, method, headers }
  stat?(key: string): Promise<{ size: number } | null>   // lets core confirm a direct upload without fetching it
  publish?(key: string): Promise<void>        // staging: make a file put kept private public at url
  unpublish?(key: string): Promise<void>      // staging: make it private again
  isPublished?(key: string): Promise<boolean> // staging: lets vandra check find a published asset left private
  keys?(): AsyncIterable<string>              // every key, so vandra check can find unused files
}
```

`signedUploadUrl` is given the file's size and SHA-256 in `meta`, and should sign a request that accepts only that content, because the key is the hash and core does not read a directly uploaded file back.

`@vandra/assets-s3` signs a `PUT` that fixes the length, the content type and the SHA-256, so the bucket refuses any other file. Its credentials may be a function, asked before every signature, so short-lived credentials from a role can be refreshed.

`@vandra/assets-vercel-blob` cannot sign a hash, since Vercel Blob checks only the path, the largest size and the content type of a presigned upload. It lands the file under `incoming/` instead, and `stat`, which core calls to complete the upload, reads it back once, checks its SHA-256 against the key and only then moves it to where `put` would have put it. A file that does not match is deleted and the upload refused.

`url` is asynchronous so that a private bucket can return a signed, expiring URL. When a project sets `publicRead: false` and the asset store cannot sign URLs, assets are served through the server at `GET /v1/assets/:id` with the same access checks as documents.

An asset store with the `staging` capability keeps a file private from `put` until core calls `publish`, which it does when the asset document is published, and calls `unpublish` when it is unpublished. On S3 staging is two prefixes (or two buckets), not ACLs or object tags, because those are not available on every S3-compatible service. A bucket policy makes one prefix public and not the other. A Vercel Blob store is public or private as a whole, so a public store keeps drafts in a second, private store, and publishing copies the file across through the server. A private store keeps them under a second prefix. Until then core hands out the `GET /v1/assets/:id` route as the file's URL, so a draft image shows in the Studio and in local preview without being public.

| Package | Stores binaries in | Status |
| --- | --- | --- |
| `@vandra/assets-fs` | A folder, typically `public/media`. New uploads wait in `.vandra/assets` until published (`staging`). Accepts a list of allowed kinds of file, which a project can extend, and SVG only with `allowSvg: true` | Built |
| `@vandra/assets-s3` | Any S3-compatible bucket, including R2. Signed upload and read | Built. Tested against a simulated bucket, not yet a real one |
| `@vandra/assets-vercel-blob` | A Vercel Blob store, public or private. Drafts in a second, private store or under a prefix. Direct uploads checked against their hash. Signed reads from a private store | Built. Tested against a stand-in for the Blob API, not yet a real store |
| `@vandra/assets-github` | The repository, under `public/media`, committed with the document that uses it | Designed, not built |

`assets-github`, when built, is what lets a project move from local files to a hosted Studio without adding a storage account. It shares a commit queue with `store-github`. An upload puts both the binary and its `vandra.asset` document on the drafts branch, in one commit. Both are copied to the production branch in the same commit that publishes the first document to use the asset. Nothing reaches the production branch at upload time, so an upload causes no build and the production branch never holds an asset document without its file. It enforces a per-file size limit (25 MB by default, and never above GitHub's own file limit) and warns as the repository grows. Sites with video or large media libraries should use a bucket.

Image resizing is a plugin, because it depends on the runtime and on whether a CDN already does it.

## Conformance kit

`@vandra/connector-testkit` is a test suite any store runs against itself.

```ts
import { runStoreConformance } from '@vandra/connector-testkit'
import { myStore } from './index'

runStoreConformance(() => myStore({ /* test config */ }))
```

It verifies the required methods and each declared capability, checks that undeclared capabilities are really absent, and prints the capability table for the README. It can also write the outcome as a `conformance.json`, which a published connector ships and the community directory reads for its badge ([section 11](11-packages-and-repository.md)). A community connector is listed in the directory automatically. This is the mechanism that lets the ecosystem grow without core maintainers reviewing every connector.

## Moving between stores

`vandra export` writes every document and asset to a portable archive, which is the `content/` layout plus a `drafts/` folder, an `assets/` folder and a manifest. `vandra import` loads one into any configured store. Starting on files and moving to Postgres later is one command each way, and a nightly export is a complete backup. The end-to-end suite checks that an export from any first-party store, imported into any other, gives identical query results. An import validates nothing, runs no hooks and applies no access rules, since it must leave documents exactly as they were, so `vandra check` is the step to run after it.
