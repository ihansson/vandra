# @vandracms/store-postgres

The Postgres document store (spec section 06): queries, drafts, history and full-text search run by the database, and safe to write from several server instances at once.

```ts
// vandra.config.ts
import { postgresStore } from '@vandracms/store-postgres'

export default defineConfig({
  schema,
  store: postgresStore({ url: process.env.DATABASE_URL! }),
})
```

The tables, how queries are translated and what is handed back to core are described in [`@vandracms/store-sql`](../store-sql/README.md), which this package and the SQLite store share.

## Options

| Option         | Default                   | Meaning                                                                                                                                                                              |
| -------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`          |                           | A connection string. The store opens its own pool with `pg` and closes it                                                                                                            |
| `pool`         |                           | A pool to use instead of `url`: `pg`'s `Pool`, or one with the same `query` and `connect`. Not closed by the store. Give it an `error` listener, see below                           |
| `tablePrefix`  | `vandra_`                 | Put in front of every table name                                                                                                                                                     |
| `createTables` | `true`                    | Create the tables on first use. With `false`, a role without that right can run the store                                                                                            |
| `search`       | `true`                    | Keep a `tsvector` column with a GIN index and declare `search`                                                                                                                       |
| `schema`       |                           | Only for use without core, which passes the schema itself                                                                                                                            |
| `history`      | `{ keep: 100, days: 30 }` | The newest `keep` revisions of each document are kept, then one an hour for `days` days. A deleted document's history goes after `days` days. `{ thin: false }` keeps every revision |

Give `url` or `pool`, not both. Beyond the store interface the store has `ready()`, which creates the tables now, and `referencing(id, { perspective })`. A pool you pass needs a listener of its own, `pool.on('error', …)`: `pg` raises `error` when an idle connection is lost, as in a restart or a failover, and Node exits when nobody listens. The store listens on the pool it opens for `url`, and on every connection while a write uses it. To keep the application's role from creating tables, call `ready()` once from a role that may, and run with `createTables: false`.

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
| `concurrentWriters` | Safe to write from several processes      | Yes                         |
| `aggregate`         | Groups and counts inside the store        | Yes                         |

## Several writers

A write is one transaction at the default isolation level. It locks each row it is about to replace or delete, so two writers holding the same revision cannot both win: the second waits, sees the new revision and gets `conflict`. A create is an insert that does nothing when the row exists, so of two writers creating one id exactly one succeeds. A deadlock or serialisation failure is tried again, up to three times. Creating the tables takes an advisory lock, so instances starting together do not trip over each other.

## Tests

The suite runs on [PGlite](https://pglite.dev), which is Postgres itself compiled to run inside the test process, so it needs no server and no Docker. Set `VANDRA_TEST_POSTGRES_URL` to run the same suite against a real server instead. Each store uses its own table prefix, and the tables are left behind.

PGlite has one connection. The races in the tests are therefore real statements in real transactions, but one after another. Row locks held across connections are only exercised against a real server.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 06](../../spec/06-connectors.md). Where the two differ, the specification is right and this list has a bug.

1. **Documents are `jsonb`.** Key order inside a document is not kept, and a string containing the character U+0000 is refused by Postgres. Neither matters to core, which compares documents by value.
2. **`pg` is the driver for `url`**, and the only dependency. A serverless client with a `pg`-compatible pool is passed as `pool`.
3. **`id` and `type` use the `C` collation**, so ordering by id is by code point, as in every other store, whatever the database's locale.
4. **Search uses the `simple` configuration**: no stemming and no stop words, so it behaves the same in every language and the same as the SQLite store. The text indexed for one document is capped at 200,000 characters.

## Not here yet

- `LISTEN`/`NOTIFY` for `watch`.
- Everything listed under "Not here yet" in the shared implementation.
