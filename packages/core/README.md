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
| Validation    | `validateDocument`, `validateValue`, `storeLookups`, `assertValid`               | `src/validation`         |

## Not here yet

The operation registry, the fallback query engine, access filters and the plugin host. The typed builder only produces the JSON query form. Whoever supplies the `QueryExecutor` runs it.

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

### Validation

12. **Validation takes its outside data through `ValidationLookups`.** Reference targets and uniqueness need the store, so the caller passes lookups, usually `storeLookups(store)`. Without them those checks are not run and the result lists them in `skipped`, so a write path can refuse to treat that as a pass.
13. **Structural validation also checks that a document's own id is not used by another type**, since ids are unique across types and the same lookup answers it.
14. **`_rev`, `_createdAt`, `_updatedAt` and `_updatedBy` may be absent**, because core sets them on write. `_id` and `_type` are required, and so are `_locale` and `_translationKey` on a document-localised type.
15. **Array items without `_key` (scalars) are addressed by position in issue paths.** That is the only place a number appears. The `validation` error's `path` is cut before it, since error paths address items by key. Every issue is in `details.issues`.
16. **`_key` is letters, digits, `_` and `-`, up to 64 characters**, wide enough for keys made by other Portable Text editors.
17. **An asset field's `accept` is checked when the lookup reports the asset's MIME type.** It is a structural check, rule `asset_type`.
18. **`min` and `max` count characters by code point**, items for arrays and blocks for rich text.
19. **`storeLookups` checks uniqueness by reading every published document of the type.** It is correct on every store. A pushed-down check can replace it once the query engine exists.
