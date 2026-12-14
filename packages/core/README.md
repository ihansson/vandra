# @vandra/core

The contracts everything else builds on. Core depends on nothing in the workspace and uses only web standard APIs.

| Area          | Entry points                                                                     | Source                   |
| ------------- | -------------------------------------------------------------------------------- | ------------------------ |
| Schema        | `f`, `defineType`, `defineSchema`, `defineSchemaPlugin`, `defineFieldType`       | `src/schema`             |
| Inference     | `Doc`, `AnyDoc`, `AssetDoc`, `DocInput`, `ResolvedAsset`, `TypeName`, `LocaleOf` | `src/schema/infer.ts`    |
| Manifest      | `schema.toJSON()`, `SchemaManifest`                                              | `src/schema/manifest.ts` |
| Primitives    | `StoredDocument`, `Ref`, `AssetRef`, `Actor`, ids, keys, dates, revisions        | `src/document.ts`        |
| Query form    | `Query`, `WhereForm`, `SelectForm`, `QueryResponse`                              | `src/query/form.ts`      |
| Typed queries | `createQueryApi`, `QueryBuilder`, `referencedBy`, `Where`, `QueryRow`            | `src/query`              |
| Connectors    | `DocumentStore`, `Mutation`, `StoreCapabilities`, `AssetStore`, `Unsupported`    | `src/store.ts`           |
| Patches       | `Patch`, `PatchStep`                                                             | `src/patch.ts`           |
| Patch merging | `applyPatch`, `applyPatchSteps`, `findPatchConflicts`, `getAtPath`               | `src/patch`              |
| Errors        | `VandraError`, `ErrorCode`                                                       | `src/errors.ts`          |

## Not here yet

Validation, the operation registry, the fallback query engine, access filters and the plugin host. The typed builder only produces the JSON query form. Whoever supplies the `QueryExecutor` runs it.

## Choices made where the spec was silent

These were made while implementing and are open to change.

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
