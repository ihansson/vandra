# @vandracms/core

The contracts everything else builds on. Core depends on nothing in the workspace and uses only web standard APIs. Its only dependencies are the Portable Text Markdown converter and schema, loaded when a call asks for rich text as Markdown.

| Area          | Entry points                                                                       | Source                   |
| ------------- | ---------------------------------------------------------------------------------- | ------------------------ |
| Schema        | `f`, `defineType`, `defineSchema`, `defineSchemaPlugin`, `defineFieldType`         | `src/schema`             |
| Inference     | `Doc`, `AnyDoc`, `AssetDoc`, `DocInput`, `ResolvedAsset`, `TypeName`, `LocaleOf`   | `src/schema/infer.ts`    |
| Manifest      | `schema.toJSON()`, `SchemaManifest`                                                | `src/schema/manifest.ts` |
| Primitives    | `StoredDocument`, `Ref`, `AssetRef`, `Actor`, ids, keys, dates, revisions          | `src/document.ts`        |
| Query form    | `Query`, `WhereForm`, `SelectForm`, `QueryResponse`                                | `src/query/form.ts`      |
| Typed queries | `createQueryApi`, `QueryBuilder`, `referencedBy`, `Where`, `QueryRow`              | `src/query`              |
| GET encoding  | `encodeQuery`, `decodeQuery`, `canonicalJson` for `GET /v1/query?q=`               | `src/query/encode.ts`    |
| Connectors    | `DocumentStore`, `Mutation`, `StoreCapabilities`, `AssetStore`, `Unsupported`      | `src/store.ts`           |
| Query engine  | `createQueryEngine`, `checkQuery`, `ReadRule`                                      | `src/engine`             |
| Patches       | `Patch`, `PatchStep`                                                               | `src/patch.ts`           |
| Patch merging | `applyPatch`, `applyPatchSteps`, `findPatchConflicts`, `getAtPath`                 | `src/patch`              |
| Errors        | `VandraError`, `ErrorCode`                                                         | `src/errors.ts`          |
| Validation    | `validateDocument`, `validateValue`, `storeLookups`, `assertValid`                 | `src/validation`         |
| Operations    | `createCore`, `defineOperation`, `s`, `builtinOperations`                          | `src/operations`         |
| Access        | `AccessPolicy`, `defaultAccess`, `ANONYMOUS_ACTOR`, `READ_DRAFTS`                  | `src/operations`         |
| Plugins       | `definePlugin`, `defineConfig`, `createHost`, `defineStudioPlugin`                 | `src/plugins`            |
| Migrations    | `defineMigration`, `runMigrations`, `migrationStatus`                              | `src/migrations`         |
| Roles         | `actorRoles`, `listPermissions`, `system.permissions`                              | `src/operations`         |
| Rich text     | `richText: 'markdown'`, `diffBlocks`, `markdownBlocks`, `@vandracms/core/markdown` | `src/rich-text`          |

## More in this package

The typed builder only produces the JSON query form. `createCore(...).executor({ actor })` is the `QueryExecutor` that runs it in process with the actor's permissions.

The plugin host, `defineConfig` and the three plugin entry points are described in [`src/plugins/README.md`](src/plugins/README.md), with the choices made there. A server, MCP or CLI surface starts from `createHost(config, { mode })`.

The operations layer, the content lifecycle and access control are described in [`src/operations/README.md`](src/operations/README.md), with the choices made there. Markdown rich text and its choices are in [`src/rich-text/README.md`](src/rich-text/README.md). Content migrations are in [`src/migrations/README.md`](src/migrations/README.md).

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 03](../../spec/03-data-model.md), [section 04](../../spec/04-schema-and-type-inference.md) and [section 05](../../spec/05-queries.md). Where the two differ, the specification is right and this list has a bug.

1. **Filter combinators are `$and`, `$or` and `$not`.** The spec names them without a prefix, but a bare `and` could not be told apart from a field called `and`. Keys starting with `$` are already reserved for the query form.
2. **An object in a filter means different things by field kind.** On a scalar or array it is operators. On an object field it is a nested filter. On a reference it is a filter on the target, one level deep, and a bare string is the target's id. To test whether a reference is set, use `{ author: { _id: { exists: true } } }`.
3. **A query on several types selects by type name**, the same rule the spec gives for a reference to several types.
4. **Singleton ids are the lowercased type name with dots turned into hyphens**, since ids are lowercase and cannot contain dots. Two type names that differ only by case are rejected.
5. **The store assigns `_rev`** and returns it from `write`. `contentRev` is there for stores that derive it.
6. **Store reads are exact about perspective.** `get` and `list` with `draft` return draft copies only. Core assembles the overlay a draft query shows. Only `query` pushdown applies the overlay inside the store.
7. **`store.query` returns whole documents**, not shaped rows. The store filters, sorts and pages. Core applies `select` and resolves references and assets.
8. **A failed `write` reports results up to the first failure.** Later mutations are never attempted.
9. **The schema half of a plugin is `defineSchemaPlugin`**, which holds document types and reserves a prefix. Plugin field types are plain functions made with `defineFieldType` and need no registration.
10. **Arrays of arrays are rejected**, and `unique()` is limited to top-level fields.
11. **Reference targets are checked when `defineSchema` runs**, not by the compiler. A query that selects into a missing type is still a compile error.

**Studio hints on a type are checked by `defineType`** (added in M3). `title` and `subtitle` name fields; `groups` are `{ name, title?, description?, fields }` with each field in at most one group; `columns` are field names, paths into object fields (`seo.title`) or `_id`, `_createdAt`, `_updatedAt`, `_updatedBy`, `_status`, `_locale`, and come out of `defineType` as `{ field, title?, width? }` objects; `orderBy` and each of `orderings[].by` sort by a top-level field, `_createdAt` or `_updatedAt`. A hint naming anything else is an `invalid_schema` error. Other keys pass through unchecked for Studio plugins, and field-level `studio` hints stay free-form.

### Validation

12. **Validation takes its outside data through `ValidationLookups`.** Reference targets and uniqueness need the store, so the caller passes lookups, usually `storeLookups(store)`. Without them those checks are not run and the result lists them in `skipped`, so a write path can refuse to treat that as a pass.
13. **Structural validation also checks that a document's own id is not used by another type**, since ids are unique across types and the same lookup answers it.
14. **`_rev`, `_createdAt`, `_updatedAt` and `_updatedBy` may be absent**, because core sets them on write. `_id` and `_type` are required, and so are `_locale` and `_translationKey` on a document-localised type.
15. **Array items without `_key` (scalars) are addressed by position in issue paths.** That is the only place a number appears. The `validation` error's `path` is cut before it, since error paths address items by key. Every issue is in `details.issues`.
16. **`_key` is letters, digits, `_` and `-`, up to 64 characters**, wide enough for keys made by other Portable Text editors.
17. **An asset field's `accept` is checked when the lookup reports the asset's MIME type.** It is a structural check, rule `asset_type`. It is not a security check: the MIME type is the one the uploader declared (operations decision 50).
18. **`min` and `max` count characters by code point**, items for arrays and blocks for rich text.
19. **`storeLookups` checks uniqueness by reading every published document of the type.** It is correct on every store. A pushed-down check can replace it once the query engine exists.
20. **An uploaded image is measured when the caller gives no size.** `assets.upload` reads the width and height from the bytes of a PNG, JPEG, GIF or WebP file and stores them as the asset's `width` and `height`, so `imageFrame` can apply crops and hotspots to images from the Studio, MCP or the API. A JPEG's size is the size as shown, after its EXIF orientation, which is how the Studio and `@vandracms/images` measure it. Sizes the caller passes win, and `@vandracms/images`, when installed, measures first. SVG and other formats are left without a size. The Studio measures every image in the browser before it uploads it, so a direct upload, whose bytes never pass through core, has its size too.
21. **`checkStore` and migration dry runs index unique values once per field** (decision 19 still holds for single writes). Looking each document up through the store listed the whole type again, which took minutes at a few thousand documents. They build a map per type, field and scope on first use instead. `documents.publish` does the same from 50 documents published together. A migration checks each changed copy against the published copies as it would leave them, so two copies given one value are refused and two that swap their values are not.

## The query engine

`createQueryEngine({ schema, store, assets })` checks a JSON query against the schema, hands it to the store when the store declares `query`, and otherwise answers it from an in-memory index built from `list`. It shapes the rows itself in both cases. `checkQuery(schema, query)` runs the check alone and returns the query with defaults filled in and datetimes normalised. Every failure is an `invalid_query` error with a path, such as `['where', 'author', 'nme']`.

How the engine decides the cases the query language leaves to it. These are settled too, and spec section 05 has the ones a caller can see:

1. **A filter on a localised field** sees the value the query's locale would return. With no locale it matches when any locale's value matches.
2. **Ordering by a localised field** uses the value the query's locale returns, or the default locale's value when the query names no locale.
3. **Missing values sort last** in both directions, and every order ends with `_id` so paging is stable.
4. **Cursors are keyset cursors** tied to the `orderBy` they were issued for. Using one with a different order is an `invalid_query` error.
5. **A filter through a reference tests the stored target**, not its translation in the query's locale. `_id` inside it tests the reference itself, so it works on a dangling reference.
6. **A filter on several types** has to fit at least one of them, as the `Where` type allows. Types it does not fit match nothing. A reference to several types works the same way.
7. **A multi-type selection that leaves a type out** drops that type's rows from the results and the count. A reference to several types whose target type is left out resolves to `null`.
8. **A reference in a list that resolves to nothing is dropped**, so expanded lists hold no `null`. A single reference resolves to `null`.
9. **An asset field whose asset is missing or unreadable is left out**, since its type is optional. A query that returns an asset needs an asset store unless it is `raw`.
10. **Union members, custom blocks and annotations the schema no longer knows** are returned as stored when a wildcard or `true` covers them.
11. **`includeFallback` chooses versions before the filter runs**, so a fallback version never stands in for a requested-locale version the filter removed. Reverse lookups on a localised type return the requested locale only.
12. **`_status` is added to top-level rows** in the draft perspective. `_incomplete` needs the `isComplete` option, which validation will supply. On a store without drafts the draft perspective reads published copies. A filter may name `_status` (`draft` or `published`) at its top level in the draft perspective, which is how the Studio counts unpublished drafts without reading them. A store that declares `query` is handed the filter with `_status` at the top level of `where`, beside any read rule and never inside `$and`, and applies it or answers `Unsupported` (changed in M2, so a SQL store counts drafts itself).
    12a. **`execute(query, { draftIds })` narrows the draft perspective** to the named documents: they are read as drafts and every other document as published. It is how a preview token reads. A store with `query` is asked for the published copies without the documents that have a draft shown, and the engine puts those drafts among the rows and cuts the page. The index still answers a search, a filter on `_status`, and a list with `includeFallback` on a document-localised type.
13. **Read rules** are passed per call as `execute(query, { read })`, already bound to the actor. They apply to the queried types, reference expansion, reverse lookups, assets and filters through references. A hidden type returns no rows instead of an error. Checking the permission to read drafts is left to the operations layer.
14. **Search without a search-capable store** is a case-insensitive match of every word against the document's strings. Results keep the query's order, not a relevance order.
15. **The index is lean.** It keeps system fields, scalar fields, references, lists of scalars or references, the scalar parts of objects and each use of an asset. Rich text, unions, `json` fields, lists of objects and an asset document's `lqip` are left out, and so are fields the schema does not know. A filter can only ask whether a left-out field exists, which the index still answers. The index stays current through `watch`, else the store's version token, else `engine.invalidate(ids)`.
16. **Scalar strings are kept whole however long they are**, because `contains`, `startsWith` and ordering need them. The index therefore grows with the length of scalar fields, though not with rich text or blocks.
17. **Whole documents are read from the store when a query returns them**, with `store.get`, and only for the rows on the page being returned. A selection that names only indexed fields reads nothing. The last 256 documents read are kept (`index: { cacheSize }`). `index: { lean: false }` holds every document whole instead.
18. **Reference edges are taken from the whole document** when it is indexed, so references inside rich text and blocks still count for reverse lookups.
19. **Text search without a search-capable store reads every candidate document**, 200 at a time, since most text is in the values the index leaves out. It is correct and slow: about 0.4 s for 8,000 posts on the file store.
20. **A document that has left the store since it was indexed** is returned without its left-out fields until the index hears of the change.
21. **A store that runs queries is told the schema, and asked less.** The engine calls the store's optional `bind({ schema })` when it is created. It pushes a query only for the types the filter fits, so a store never judges that, and answers at once when none do. It keeps a list with `includeFallback` on a document-localised type when the read rule is a filter, because versions are picked among readable documents before the filter applies. A filter through a reference is resolved to ids for a store that runs queries. The engine asks the store which documents of the target type pass, adding the target type's read rule, and puts their ids in the filter. A read rule that looks through a reference is resolved the same way, and its own targets are tested as stored, as in the index. When more than 1,000 targets of one type pass, the index answers instead. The steps are separate reads, so a write between them can show in one and not the other.
22. **A store with `referencing` answers for reference edges.** `engine.referencing` asks it, once for each perspective, and does not build the index to guard a delete or to answer `documents.usedBy`.

Aggregates (spec section 05, "Aggregates"), added before 1.0:

23. **`aggregate` is one more key in the JSON form, and `QUERY_FORM_VERSION` stays 1.** The change only adds, so every query that was valid still means the same. The rows come back as `items`, so the HTTP routes, the operation and the client need no new shape.
24. **A row is `{ group, count, sum?, avg?, min?, max? }`**, with the keys under `group`, so a field called `count` or `sum` cannot collide with a figure. `orderBy` names paths into that row (`count`, `group.<field>`, `sum.<field>`), which is also what the typed builder's `orderBy` accepts.
25. **Grouping is by a type's own top-level fields**: string, number, boolean, date, datetime, enum and single reference (by the id), plus `_createdAt` and `_updatedAt`. Dates and datetimes also by `year`, `month` or `day`, cut from the stored string, which for a datetime is UTC. Localised fields, lists, objects, nested fields and a referenced document's fields are left out; each could be added later without changing what exists.
26. **A key or a figure reads a value only when it has the field's JSON type**, the rule filters already follow. Anything else is the `null` key and is left out of figures. A date part is taken only from a string at least as long as the part.
27. **`sum` over no values is `0`, and `avg`, `min` and `max` are `null`.** Without `groupBy` there is always one row, as SQL gives, so "how many" never has to handle an empty list.
28. **Groups are paged by an offset cursor** tied to the groups and the order, written the same by core and the SQL stores, so a cursor from either side works on the other. `limit` defaults to 1000 groups, which a "per day" query over three years fits in.
29. **The typed builder's `.aggregate()` returns a separate `AggregateBuilder`** with `orderBy`, `limit`, `offset`, `cursor` and `page`. It drops whatever `select`, order and paging the query builder had, since they describe documents. It is refused at compile time on a query over several types.
30. **A store opts in with the optional capability `aggregate`** and answers with `groups`. A store with `query` but not `aggregate` is asked for the matching documents, without order or paging, and core groups them. A store without `query` is grouped from the lean index, which already holds every value a key or figure reads, so no document is read whole.

## Field conditions, warnings and type groups

What these promise is in [section 04](../../spec/04-schema-and-type-inference.md). The choices made inside the package:

1. **A condition object is operators when every key is an operator name**, and a nested condition on an object field's own fields otherwise. `defineType` checks the condition against the field kinds, so `matchesCondition` needs no schema. An object field whose own fields are called `eq`, `exists` and so on can only be tested field by field through `$and`.
2. **Operators behave as in a query.** `ne` and `nin` hold for an absent field, comparisons need the same type on both sides, and `contains` is a substring test on strings and a membership test on lists of scalars.
3. **Datetime and date operands must already be in the stored form** (`YYYY-MM-DDTHH:mm:ss.sssZ`, `YYYY-MM-DD`). `defineType` refuses anything else rather than normalising, because a field's definition is never rewritten.
4. **A condition cannot test a localised field**, since it has one value per locale and the condition would have to name one. Fields of a document-localised type are plain and can be tested.
5. **`$role` with no roles given tests against none**, so `{ $role: 'admin' }` is false and `{ $role: { nin: ['admin'] } }` is true.
6. **`requiredWhen` is evaluated during the walk with the values beside the field**, so it works inside objects, list items, union members and blocks. `validateValue` on its own has no siblings and never applies it; document validation does.
7. **A `requiredWhen` issue has rule `required`**, with a message that says the requirement comes from the values beside the field, so agents and the Studio need no new rule.
8. **Warnings have rule `custom` and level `complete`**, and are never checked below the complete level. A warning validator that throws is reported as a warning, not an issue.
9. **`ValidationResult.warnings` is always present**, an empty list when there are none. Code that builds a `ValidationResult` by hand has to add it.
10. **`documents.publish` returns warnings with the id of their document**, the same shape a publish failure uses for issues. `assets.upload` does not return warnings: asset documents rarely carry `.warn()` and its output is shared with uploads that reuse a file.
11. **A type's `studio.hidden` may only test `$role`**, because there is no document to read field values from in a type list.
