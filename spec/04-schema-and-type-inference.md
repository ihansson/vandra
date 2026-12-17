# 04. Schema and type inference

The schema is an ordinary TypeScript value, and document types are inferred from it by the compiler with no generated files. This is the same technique Zod and Drizzle use.

## Defining a schema

```ts
// schema.ts
import { defineSchema, defineType, f } from 'vandra'
import { seoFields } from 'vandra-plugin-seo/schema'

export const person = defineType({
  name: 'person',
  description: 'Someone who writes for the site.',
  fields: {
    name: f.string().required(),
    photo: f.asset({ accept: 'image/*' }),
  },
})

export const post = defineType({
  name: 'post',
  description: 'A blog article.',
  localized: true,                                   // one document per locale
  fields: {
    title: f.string().required().max(120),
    slug: f.string().required().unique(),            // unique within each locale
    publishedAt: f.datetime().default(() => new Date()),
    author: f.reference('person').required(),
    body: f.richText(),
    blocks: f.array(
      f.union({
        hero: f.object({ heading: f.string().required(), image: f.asset() }),
        quote: f.object({ text: f.string().required(), by: f.string() }),
      }),
    ),
  },
})

export const settings = defineType({
  name: 'settings',
  singleton: true,
  fields: {
    siteName: f.string().required(),
    tagline: f.string().localized(),                 // one document, a value per locale
  },
})

export const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [person, post, settings],
  assetFields: { credit: f.string() },               // extra fields on every asset
  plugins: [seoFields()],                            // types and field types from plugins
})
export type Schema = typeof schema
```

Everything that affects inferred types is in this one file: the project's own types, extra asset fields, locales, and the schema half of any plugin. A plugin's schema entry point (`vandra-plugin-seo/schema`) contains only schema definitions and has no server dependencies, so importing `Schema` into a frontend pulls in nothing else.

## Inferring document types

```ts
import type { Doc } from 'vandra'
import type { Schema } from './schema'

type Post = Doc<Schema, 'post'>
// {
//   _id: string; _type: 'post'; _rev: string
//   _createdAt: string; _updatedAt: string; _updatedBy: string
//   _locale: 'en' | 'de'; _translationKey: string
//   title: string
//   slug: string
//   publishedAt?: string
//   author: Ref<'person'>
//   body?: PortableText
//   blocks?: Array<
//     | { _key: string; _type: 'hero'; heading: string; image?: AssetRef }
//     | { _key: string; _type: 'quote'; text: string; by?: string }
//   >
// }

type Settings = Doc<Schema, 'settings'>
// { ...; siteName: string; tagline?: { en?: string; de?: string } }
```

No command was run and no file was written to get these types. Editing `schema.ts` updates them on the next keystroke.

## Rules that make inference hold

1. **Each builder call carries its type in a generic parameter.** `.required()` changes the inferred type from `T | undefined` to `T`.
2. **References name their target by string.** `f.reference('person')` keeps the literal `'person'` in the type. The name is resolved against the full type list inside `defineSchema`, which also rejects a reference to a type that does not exist. Passing the type object itself makes the compiler give up when two types reference each other, which is common in real schemas.
3. **`defineType` uses a `const` type parameter**, so type names, enum values and union tags stay literal instead of widening to `string`.
4. **Frontends import the schema with `import type`**, so no schema code reaches the browser bundle.
5. **Inference is lazy per type.** `Doc<Schema, 'post'>` computes only the `post` type and the references it names, not the whole schema.
6. **No recursive string-template types.** Vandra does not type deep paths as template strings, which is a known cause of slow editors. Deep patch paths are checked at runtime. See [section 09](09-content-lifecycle.md).

## Field modifiers

| Modifier | Effect on validation | Effect on the inferred type |
| --- | --- | --- |
| `.required()` | Must be present to publish | `T` instead of `T \| undefined` |
| `.default(value)` or `.default(() => value)` | None. The value is written into the document when it is created, and into a block or list item when a patch inserts it | None. Older documents may lack the field, so only `.required()` makes it non-optional |
| `.unique()` | No other document of the type has the same value. See scope below | None |
| `.localized()` | Each locale's value is validated on its own. `.required()` applies to the default locale only | `{ [locale]?: T }`, collapsed to one value by a locale query. See [section 05](05-queries.md) for when that value can be missing |
| `.min()`, `.max()`, `.validate(schema)` | As named | None |
| `.weak()` on a reference | Exempt from integrity checks | Resolves to `T \| null` in queries |
| `.requiredWhen(condition)` | Must be present to publish while the condition holds | None. The value may be absent, so the type stays optional |
| `.warn(schema)` | A Standard Schema validator whose issues are warnings: reported at the complete level, never blocking | None |
| `.hidden(condition?)`, `.readOnly(condition?)` | None. Studio hints, see below | None |

### Uniqueness scope

`unique()` on a document-localised type is scoped to the locale, so `/en/about` and `/de/about` can share the slug `about`. Any other scope is stated explicitly: `f.string().unique({ scope: ['section'] })` makes the value unique among documents with the same `section`.

Core checks uniqueness with a query before the write. The SQL stores check it again inside the write's transaction, so concurrent writers on one database cannot both publish a value. `vandra import` copies an archive as it is and runs neither check; `vandra check` afterwards lists any value held twice. On other stores the check can race under concurrent writers, and the connector capability table says so.

### Conditional fields

A field can be hidden or read-only in the Studio, always or while a condition holds, and required only while a condition holds:

```ts
linkKind: f.enum(['none', 'internal', 'external']).default('none'),
linkUrl: f.string().hidden({ linkKind: { ne: 'external' } }).requiredWhen({ linkKind: 'external' }),
legacyId: f.string().readOnly(),
reviewedBy: f.reference('person').readOnly({ $role: { nin: ['admin', 'editor'] } }),
```

**A condition is data, not a function**, because the Studio reads the manifest and never imports the schema. It is the query form's filter ([section 05](05-queries.md)) read against the values beside the field: the document's fields for a top-level field, and the enclosing object's, list item's or block's own fields further in. `$document: { ... }` reaches the top level from anywhere. `$role` tests the caller's roles as `system.permissions` reports them: a role name, or `{ in: [...] }` or `{ nin: [...] }`. `$and`, `$or` and `$not` combine. There is no reference traversal: a reference, asset, rich text, union or `json` field can only be tested with `exists`, and a localised field cannot be tested at all. `defineType` checks every name and operator in a condition, at any depth, and `matchesCondition(condition, { values, document, roles })`, exported from core, is the one matcher the Studio and validation both use.

**`hidden` and `readOnly` are presentation hints, not access rules.** They are stored as `studio.hidden` and `studio.readOnly`, the API and agents can still write the field, and hiding never clears a stored value. A hidden field with a problem is shown, marked as hidden, so no problem is ever out of reach. Per-field access belongs to a role plugin.

**`required()` cannot be hidden.** A required field promises `T` in the inferred type, so `defineType` refuses `required()` together with `hidden()` and points to `requiredWhen()`, which leaves the type optional. `requiredWhen` cannot test `$role`, because whether a document is valid must not depend on who asks, and it cannot be combined with `required()`.

## Singletons

A type with `singleton: true` has one document whose `_id` is the type name. The client exposes it directly:

```ts
const settings = await vandra.singleton('settings')     // Settings | null
```

`singleton: true` and `localized: true` can be combined. The type then has one document per locale, and `vandra.singleton('homepage')` returns the one for the client's locale, or for a locale passed explicitly: `vandra.singleton('homepage', { locale: 'de' })`.

## Validation

The same schema value validates at runtime. Core validates every write on every surface, so a document that fails validation cannot enter a store through Vandra.

There are two validation levels, and they map onto the draft and published states described in [section 09](09-content-lifecycle.md):

| Level | Checks | Applied to |
| --- | --- | --- |
| Structural | Field names exist, values have the right shape, references point at existing documents of allowed types, ids and keys are well formed | Every write, including drafts |
| Complete | Everything structural, plus `required`, `min`, `max`, `unique`, custom validators and reference targets being published | Publishing, and every write on a store without drafts |

An editor can therefore save a half-written draft, but can never publish one.

**Warnings** come from `.warn(schema)` and never block. They are found at the complete level, kept apart from issues in `ValidationResult.warnings`, and returned as `warnings` by `documents.validate`, `documents.create`, `documents.patch`, `documents.patchMany`, `documents.restore` and `documents.publish`. `ok`, `incomplete` and `publishable` ignore them, so "`issues` is what is left before publishing" stays true for an agent that fixes and retries.

```ts
seoTitle: f.string().warn(z.string().max(60, 'Search engines cut titles after 60 characters.')),
```

Custom validators accept any Standard Schema compatible library (Zod, Valibot, ArkType), so users are not asked to learn a new validation DSL:

```ts
slug: f.string().required().validate(z.string().regex(/^[a-z0-9-]+$/)),
```

## The schema manifest

`schema.toJSON()` produces a serialisable manifest of types, fields, descriptions and constraints. The Studio, the MCP surface, the GraphQL surface and non-TypeScript clients all read the manifest. The TypeScript value remains the single source of truth.

Every type and field takes a `description`. It appears as help text in the Studio and as tool and parameter documentation for AI agents, so one sentence written once serves both.

Studio presentation hints (field groups, a preview title, a list ordering) live in an optional `studio` key on types and fields. They are plain data, are ignored by everything except the Studio, and have no effect on types. `defineType` checks them all the same: a hint (`title`, `subtitle`, `groups`, `columns`, `orderBy`, `orderings`) that names a field the type does not have is a schema error.

- **Field groups** are `{ name, title?, fields, description?, collapsed? }`. `collapsed: true` only sets how the section starts. The editor opens and closes it, and the Studio keeps that per browser.
- **Type groups** sit on the schema, so that plugin types can be placed too: `defineSchema({ studio: { typeGroups: [{ name, title?, types, collapsed? }] } })`. Ungrouped types follow in schema order. A name that is not a type, or a type in two groups, is a schema error. The manifest carries them under an optional top-level `studio` key.
- **`studio.hidden` on a type** is `true` or a condition on `$role` only. The type leaves the Studio's type list and "Go to"; its documents still open from references, search and plugin screens.
- **Group titles and descriptions are plain strings.** The Studio's string catalogue translates them by schema path, such as `schema.page.groups.seo.title` or `schema.typeGroups.blog.title`, so the schema's shape does not change for translation.

The manifest also gains `requiredWhen` and `customWarnings: true` on fields. All of these are additive: `manifestVersion` stays 1.

## Limits to be honest about

- **The schema must be importable as a type where queries are written.** In a single repository or monorepo this is free. A frontend in a separate repository needs the schema published as a package, or the optional `vandra typegen` command, which emits a `.d.ts` from the manifest. Codegen is a fallback, never the default. The file describes documents as stored, which is what `Doc<Schema, Name>` describes, and a test checks the two have the same shape. It has no imports, so it can be copied into a project with no Vandra package installed.
- **Compiler cost grows with schema size.** The design goal is 200 document types with sub-second completion, guarded by a type-performance benchmark that is part of `pnpm check`. The benchmark schema includes localised types, unions of 20 block types and plugin types, since those are the expensive cases. It times a full type check of the schema and a file of queries against it, which does all the work an editor does lazily and so is an upper bound on editor latency, not a measurement of it. At 200 types the full check takes about 1.5 seconds on TypeScript 5.9, the compiler a new project gets, against a budget of 3, and about 0.4 seconds on TypeScript 7. Most of the 5.9 time is a fixed cost of about a second that a 20-type schema pays too. If the budget cannot be held, the fallback is the same `typegen` command used as a cache.
- **Schemas edited at runtime cannot be inferred.** Schema lives in code. A hosted Studio can display the schema, but changing it is a code change and a deploy.
- **Non-TypeScript consumers get no inference.** They get the manifest, the OpenAPI document and optionally the GraphQL schema, and can generate types from any of those with their own tooling.
