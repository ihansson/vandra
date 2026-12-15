# Content migrations

Spec section 09, "Schema changes and existing content". `defineMigration` makes a migration and `runMigrations` runs the ones that have not run. `vandra migrate` (M3 stream J) is the CLI around them: it loads `migrations/*.ts` in file order and prints the report.

```ts
// migrations/2026-12-20-split-name.ts
import { defineMigration } from 'vandra'

export default defineMigration({
  name: 'split-name',
  types: ['person'],
  up(doc) {
    const [first, ...rest] = String(doc.name ?? '').split(' ')
    return { ...doc, firstName: first, lastName: rest.join(' '), name: undefined }
  },
})
```

```ts
const report = await runMigrations(host.core, migrations, { dryRun: true })
const status = await migrationStatus(host.core, migrations)
```

A core instance can be passed as the target: it has `schema`, `store` and an `engine` the runner tells about the writes. `{ schema, store }` works too.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../../../spec/README.md), here [section 09](../../../../spec/09-content-lifecycle.md). Where the two differ, the specification is right and this list has a bug.

1. **A migration is applied to each copy on its own**, published first, with `{ perspective, schema }` as the second argument of `up`. A published copy must pass complete validation afterwards and a draft must pass structural validation. Any copy that would not, or an `up` that throws, fails the migration: it writes nothing, its problems are listed with each document's id, perspective and issues, and the migrations after it are reported as `blocked`.
2. **`up` returns the whole document.** Fields set to `undefined` are removed, system fields are kept from the stored copy whatever is returned, and `undefined` leaves the copy as it is. A copy that comes back equal is not written.
3. **A migrated copy gets `_updatedAt` and `_updatedBy` of the run**, by default `system:migrate`. History records the operation as `migrate:<name>`.
4. **The changed copies and the record are one store write**, so a store with transactions applies a migration whole or not at all. Without transactions a failure part way through leaves the earlier copies changed and no record, and the error says so.
5. **A draft started from a published copy the migration changed is pointed at the new published revision** (`_baseRev`) in a second write, so publishing it is not taken for a conflict. If that write fails, the migration stands and the report carries a warning.
6. **The record is a published document of type `vandra.migration` with id `vandra-migration-<name>`**, holding `name`, `appliedAt`, `appliedBy`, `changed` and the description. It is not a schema type, so no query, tool or Studio list shows it, and `system.check` skips it. It travels with an export and, in a git-backed project, is committed with the content it changed.
7. **A dry run checks everything and writes nothing**, and later migrations in the same run see what the earlier ones would have left.
8. **Migrations do not run hooks or emit events.** They write through the store, not through operations, so webhooks do not fire for them. A project that needs a rebuild afterwards triggers one itself.
9. **The name is lowercase letters, digits, `-` and `_`**, at most 100 characters. Two migrations of one name are refused, and so is a type that is not in the schema.
