# @vandracms/store-sql

The implementation `@vandracms/store-sqlite` and `@vandracms/store-postgres` share (spec section 06). It is published only because those two depend on it, and it is not for direct use: install one of them. Its exports can change in any release, without the notice the other packages give.

A store is `createSqlStore({ name, driver, concurrentWriters, ... })`. The driver is the only thing the two packages write themselves: four methods (`all`, `run`, `transaction`, `close`) and a dialect name. Everything else is here.

| File             | Holds                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/store.ts`   | The store: tables on first use, `get`, `list`, `write`, `query`, `history`, `search`, `version`, `referencing` |
| `src/query.ts`   | The JSON query form to SQL, or `Untranslatable`                                                                |
| `src/dialect.ts` | Everything SQLite and Postgres say differently: the tables, JSON access, search                                |
| `src/sql.ts`     | A tagged template that keeps statement text and parameters in step                                             |
| `src/driver.ts`  | The `SqlDriver` interface                                                                                      |
| `test-support/`  | The two test suites both stores run: query equivalence and a document's life through core                      |

## Tables

Created on first use, each statement safe to repeat. `vandra_` is the default prefix.

| Table              | Columns                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vandra_documents` | `id`, `perspective`, `type`, `locale`, `translation_key`, `rev`, `doc` (JSON), `created_at`, `updated_at`. Unique on (`id`, `perspective`). Indexed on (`type`, `perspective`) and (`translation_key`, `locale`) |
| `vandra_refs`      | `from_id`, `from_perspective`, `path`, `to_id`. One row for each reference anywhere inside a document                                                                                                            |
| `vandra_history`   | `seq`, `id`, `perspective`, `rev`, `actor`, `time`, `operation`, `patch`, `doc`                                                                                                                                  |
| `vandra_meta`      | `key`, `value`. Holds the table layout number and the version counter                                                                                                                                            |

SQLite adds `vandra_search`, an FTS5 table keyed by the document row. Postgres keeps a `search` column of type `tsvector` on the documents table, with a GIN index.

A user's schema never changes these tables. A document is one JSON value, and its type's fields are read out of it by path.

## How a query is answered

Core hands `query` the checked query with read rules already merged into `where`. `translate` turns it into one statement, or throws `Untranslatable`, in which case the store answers `Unsupported` and core runs the query with its own engine. The rule throughout is that a slower right answer beats a fast wrong one.

To know what a filter on a field means the store needs the schema: `{ author: 'ada' }` is a reference test on one field and a string test on another. Core passes it through `bind` before any query. Without it only system fields can be filtered and ordered on.

What is translated:

- Every operator on strings, numbers, booleans, dates, datetimes and enums, with the engine's exact typing: a number never equals a string, `ne` and `nin` match a missing value, `exists` counts a JSON `null` as present.
- Object fields to any depth, lists of scalars and lists of references (`contains`, `exists`), reference fields by id.
- Field-level localisation, with and without a locale on the query, following the fallback chain.
- Document-level localisation, including `includeFallback`.
- `$and`, `$or`, `$not`, system fields, `_status` in the draft perspective, several types in `from`.
- `orderBy` on any sortable field with missing values last, `limit`, `offset`, cursors in core's own format, `count`, and `search`.

A filter through a reference onto the target's fields (`{ author: { name: 'Ann' } }`) never reaches the store in that form. Core first asks the store which authors pass, with the caller's read rule for authors, and then sends the filter with their ids in its place.

What goes back to core:

- A query with more than 30,000 parameters, because SQLite takes 32,766 in one statement.
- Anything the translator does not recognise, and a value of the wrong type for its field.

## Tests

`test/translate.test.ts` covers the statement builder and what is refused. The real proof is in the two store packages, which both run `test-support/equivalence.ts`: the same 150 documents in the SQL store and in the memory store, about 1,300 queries through core's engine over each (31 written by hand, the rest from a seeded generator, each under four read rules), and identical answers page by page. The same queries run again with a few named drafts shown, as a preview link reads. It also asserts that none of them was handed back as `Unsupported`, apart from the one case the engine keeps for itself. Breaking the translation on purpose (the `ne` rule, the missing-value rule for localised fields, the cursor, `_status`, lists of references) makes it fail.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 05](../../spec/05-queries.md), [section 06](../../spec/06-connectors.md) and [section 09](../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **The schema arrives through `bind`.** The spec says a store never needs to understand the schema, and this one still works without it, but it cannot translate a filter on content without knowing each field's kind. `bind` is a new optional method on the store interface, called by the query engine when it is created. The stores also take `schema` as an option for use without core.
2. **Nothing is translated loosely.** Each test is typed in SQL the way the engine types it in JavaScript, using `json_type` and `jsonb_typeof`. A document left over from an older schema, with a string where a number now belongs, is filtered and ordered exactly as the engine would.
3. **A fourth table, `vandra_meta`.** The spec names three. The version token needs a counter that every write bumps inside its transaction, and the layout number lets a store refuse tables written by a newer version of itself.
4. **`refs` holds every reference, found without the schema**, with its path (`author`, `body.2.asset`). It backs `referencing`, a new optional store method the delete guard and `documents.usedBy` use in place of core's in-memory edge index. Filters on reference fields read the JSON directly, which is exact for localised fields too.
5. **History keeps the whole document at each revision**, which restore needs, and the patch when core gives one. It is thinned by the file store's rule: the newest 100 revisions of each document are kept, then the last of each hour for 30 days. A document's history is thinned each time its row count reaches a multiple of 32, inside the write's transaction. The count is read from the table, because a serverless process may live for one write. The history of a document that is gone and was last written more than `days` days ago is dropped whole, so deleted content expires; until then it can be restored. That sweep runs after a write, at most once a day across every process on the database: the `swept` row of `vandra_meta` says when, and the first process to update it does the work. A write with `history: false` is not recorded. The `history` option changes `keep` and `days`, and `{ thin: false }` keeps every revision, those of deleted documents included, at the cost of a table that grows with every write.
6. **Strings order by code point, where the engine orders by UTF-16 code unit.** The two differ only between a character outside the Basic Multilingual Plane (most emoji) and one from U+E000 to U+FFFF (private use, some compatibility forms). Within one store paging is consistent either way.
7. **Search matches whole words by prefix**, every word required, case-insensitive, over the strings in a document's own fields. Core's basic match is by substring, so `ebra` finds "zebra" there and not here. `search` in a query and the store's own `search` method use the same index.
8. **A draft-perspective search looks at what the draft perspective shows**: the draft where one exists, else the published copy.
9. **A localised field filtered without a locale looks at the schema's locales.** The engine looks at every key the stored value has. They differ only for a value left in a locale the schema has since dropped.
10. **When two versions of one document share a locale**, which validation forbids, a fallback list picks the one with the smaller id. The engine picks whichever it read first.
11. **The engine stopped pushing two things**, so that the store never has to guess. It only names types the filter fits. And it keeps a list with `includeFallback` on a document-localised type when the caller's read rule is a filter, because the versions must be picked among readable documents before the filter applies, and a merged filter cannot say which part is which.

12. **Aggregates are one `GROUP BY` over the filtered rows**, with keys and number values typed as filters type them, so a mistyped value is a `null` key and is left out of figures, as in the engine. The order and paging are done in SQL with `LIMIT` and `OFFSET`, one row past the page to know whether there is another. The store declares `aggregate`.
13. **Sums and averages are in double precision**: `TOTAL` in SQLite, which also never overflows on large integers, and `float8` in Postgres. Core adds in JavaScript, so a sum of fractions can differ from core's in the last digits. Whole numbers agree exactly up to 2^53. The equivalence suite rounds figures to 12 significant digits before comparing.
14. **A published `.unique()` value is checked again inside the write's transaction.** Core checks it before the write, which is enough for one process, but two servers on one SQLite file or several on one Postgres database could both pass that check and both publish. Once every mutation of a write is applied, and before it commits, the store looks up each unique value of the published copies the write leaves for another published document of the type with the same value and the same `scope` values (and the same `_locale` for a document-localised type with no scope). If one has it, the whole write is refused with `conflict`, naming the document that holds it. Checking at the end rather than after each mutation lets one write move a value between documents. The values of one field are looked up together, 500 at a time, so a write of many documents reads the table once per unique field and not once per document. The guard needs the schema, which core hands the store when it starts; `vandra import` and `vandra migrate` write to the store without core, so it does not run for them. That is meant: an import copies an archive as it is and `vandra check` afterwards finds a value held twice, and a migration checks unique values itself before it writes. Of two copies written together with one value, the later is refused. Postgres first takes a transaction-scoped advisory lock on each value, in sorted order so two writes cannot deadlock, since under read committed two transactions would not see each other's rows; SQLite's `BEGIN IMMEDIATE` already makes writers take turns. Drafts are not checked, as in core. A unique reference is compared by the id it points to, where core compares the whole reference, so two references to one document that differ only in `_weak` count as the same here.

## Not here yet

- Field indexes derived from the schema (spec section 06 calls them an optional optimisation). Every filter on content reads the JSON of each candidate row.
- `watch`. The Studio polls.
- A filter through a reference as one statement with a join. It takes two or more, and core answers from its index when more than 1,000 targets match.
