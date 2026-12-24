# @vandracms/store-sqlite

The SQLite document store (spec section 06): every document in one database file, with queries, drafts, history and full-text search run by the database.

```ts
// vandra.config.ts
import { sqliteStore } from '@vandracms/store-sqlite'

export default defineConfig({
  schema,
  store: sqliteStore({ path: './data/content.db' }),
})
```

A single SQLite file on a small server is a complete production setup for most sites, run as one instance. For several server instances use `@vandracms/store-postgres`.

The tables, how queries are translated and what is handed back to core are described in [`@vandracms/store-sql`](../store-sql/README.md), which this package and the Postgres store share.

## Options

| Option         | Default                   | Meaning                                                                                                                                                                              |
| -------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `path`         |                           | The database file. Its folder is created when missing. `:memory:` keeps everything in the process                                                                                    |
| `database`     |                           | An open database to use instead of `path`: `node:sqlite`, `better-sqlite3` or `bun:sqlite`. Not closed by the store                                                                  |
| `tablePrefix`  | `vandra_`                 | Put in front of every table name                                                                                                                                                     |
| `createTables` | `true`                    | Create the tables on first use                                                                                                                                                       |
| `search`       | `true`                    | Keep an FTS5 index and declare `search`                                                                                                                                              |
| `schema`       |                           | Only for use without core, which passes the schema itself                                                                                                                            |
| `history`      | `{ keep: 100, days: 30 }` | The newest `keep` revisions of each document are kept, then one an hour for `days` days. A deleted document's history goes after `days` days. `{ thin: false }` keeps every revision |

Give `path` or `database`, not both. Beyond the store interface the store has `ready()`, which creates the tables now instead of on first use, and `referencing(id, { perspective })`.

With `path` the store uses Node's built-in `node:sqlite`, which needs Node 22.13 or later and no install step. On another runtime, open the database yourself and pass it as `database`.

## Capabilities

| Capability          | Meaning                                   | Supported                   |
| ------------------- | ----------------------------------------- | --------------------------- |
| `query`             | Filters, sorts and pages inside the store | Yes                         |
| `transactions`      | Multi-document writes are atomic          | Yes                         |
| `drafts`            | Separate draft and published copies       | Yes                         |
| `history`           | Revision history                          | Yes                         |
| `search`            | Full text search                          | Yes, unless `search: false` |
| `watch`             | Change notifications                      | No                          |
| `version`           | Cheap version token                       | Yes                         |
| `concurrentWriters` | Safe to write from several processes      | No                          |
| `aggregate`         | Groups and counts inside the store        | Yes                         |

## One writing process

A write is one `BEGIN IMMEDIATE` transaction, so SQLite's own lock keeps two processes on the same file from corrupting each other: the second waits up to five seconds for the first. That is protection, not a way to scale. Run one server instance on a file. A file opened by `path` is put in WAL mode, so readers in other processes, such as a build, carry on during a write.

Inside one process, statements outside a transaction wait for a transaction in progress, so a read never sees a write that is then rolled back.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. **`node:sqlite` is the built-in driver**, so the package has no native dependency to compile. Any synchronous database with `prepare`, `exec` and `close` can be passed in its place.
2. **The documents table has an integer key beside (`id`, `perspective`)**, which is unique but not the primary key the spec names. FTS5 needs an integer row id to delete a document's text without scanning the index.
3. **The search index stores its own copy of each document's text.** A contentless index would be smaller but needs a newer SQLite than some hosts have.

## Not here yet

- libSQL (Turso) and Cloudflare D1, which the spec lists for this package. Both need their own driver. libSQL's is small. D1 has no transaction that can read and then decide, so a conditional write has to be expressed as one batch, which is its own piece of work.
- Everything listed under "Not here yet" in the shared implementation.
