# 05. Queries

Vandra has one query interface, and it works the same on every store. Queries are written with a typed builder whose result type is inferred from the selection, and which compiles to a serialisable JSON query. A query that names a field the schema does not have is a compile error.

```ts
import { createClient } from '@vandracms/client'
import type { Schema } from '../cms/schema'

const vandra = createClient<Schema>({ url: 'https://cms.example.com' })

const posts = await vandra
  .from('post')
  .locale('en')
  .where({ publishedAt: { lte: new Date() } })
  .select({
    title: true,
    slug: true,
    author: { name: true, photo: true },      // follows the reference
  })
  .orderBy('publishedAt', 'desc')
  .limit(10)

// posts: Array<{
//   title: string
//   slug: string
//   author: { name: string; photo?: ResolvedAsset }
// }>
```

## What is checked at compile time

- `from('post')` accepts only type names in the schema.
- `where` keys must be fields of that type and operators must fit the field (`lte` on a datetime, `contains` on a string or array).
- `select` keys must exist. Selecting into a reference continues with the referenced type's fields.
- `orderBy` accepts only sortable scalar fields.
- The result type contains exactly the selected fields, with optionality carried from the schema.

## Selection

Selection is where a page builder query is won or lost, so its rules are spelled out in full.

### No `select`

Omitting `select` returns whole documents typed as `Doc<Schema, 'post'>`, with two conveniences applied: asset fields are resolved (see below) and references are left as `{ _ref }`.

### The wildcard

`'*': true` selects every field at that level. Other keys at the same level then override or expand individual fields. This is how a landing page with 15 block types and resolved links is fetched in a few lines:

```ts
const page = await vandra
  .from('page')
  .where({ slug: 'pricing' })
  .select({
    '*': true,
    blocks: {
      '*': true,                                        // every block type, every field
      teamList: { '*': true, members: { name: true, photo: true } },   // expand one reference
    },
  })
  .first()
```

### Unions

Inside a union field, selection keys are union tags. Each tag takes its own selection, and `'*': true` covers every tag not listed. Tags that are neither listed nor covered by a wildcard are left out of the result. `_key` and `_type` are always returned, so the result is a discriminated union. A selection may still name them (`_key: true`), which changes nothing:

```ts
// blocks: Array<
//   | { _key: string; _type: 'hero'; heading: string; image?: ResolvedAsset }
//   | { _key: string; _type: 'teamList'; title?: string; members: Array<{ name: string; photo?: ResolvedAsset }> }
//   | ...
// >
```

### References to several types

A reference that allows several types is selected the same way as a union, keyed by type name, and the result is discriminated on `_type`:

```ts
.select({ owner: { person: { name: true }, organisation: { legalName: true } } })
// owner: { _type: 'person'; name: string } | { _type: 'organisation'; legalName: string }
```

### Assets

An asset field is always returned resolved, because nearly every caller needs the URL and it is a single bounded lookup:

```ts
type ResolvedAsset = {
  _ref: string
  url: string
  mimeType: string
  width?: number; height?: number; lqip?: string
  alt?: string                     // this use's alt, falling back to the asset's
  crop?: Crop; hotspot?: Hotspot
  // plus any per-use fields and assetFields from the schema
}
```

`.raw()` on a query turns this off and returns asset fields as stored.

### Reverse references

`referencedBy` adds a field to the selection under a name the caller chooses. It takes its own filter, order and limit, so an author with thousands of posts cannot blow up a query. The default limit is 20.

```ts
import { referencedBy } from '@vandracms/client'

const authors = await vandra.from('person').select({
  name: true,
  latestPosts: referencedBy('post', 'author', {
    select: { title: true, slug: true },
    orderBy: ['publishedAt', 'desc'],
    limit: 3,
  }),
  postCount: referencedBy('post', 'author', { count: true }),
})
// Array<{ name: string; latestPosts: Array<{ title: string; slug: string }>; postCount: number }>
```

The second argument must be a reference field on the named type that can point at the type being queried. Anything else is a compile error.

### Inside rich text

A rich text field is selected like a union, keyed by the `_type` of its custom blocks and annotations. Text blocks are always returned whole. This lets a query resolve the links and embeds in an article in the same request, instead of the frontend making one request per link:

```ts
.select({
  title: true,
  body: {
    '*': true,                                   // all blocks and annotations as stored
    callToAction: { '*': true, page: { slug: true } },    // a custom block: expand its reference
    internalLink: { '*': true, target: { slug: true, _type: true } },   // an annotation in markDefs
  },
})
```

Asset fields inside custom blocks are resolved automatically, as everywhere else. With no selection, references inside rich text are returned as `{ _ref }`.

## Query capabilities

| Feature | Form |
| --- | --- |
| Filter | Equality, comparison, `in`, `contains`, `exists`, combined with `$and`, `$or`, `$not` (the `$` keeps them apart from fields of those names) |
| Filter through a reference | `where({ author: { name: 'Ada' } })`, one level deep |
| Reference traversal | Nested `select` on a reference field, to a configurable depth limit (default 5) |
| Reverse references | `referencedBy(type, field, options)` |
| Several types at once | `from(['post', 'page'])`, with the result typed as a union on `_type` |
| Paging | `limit` with `offset` or an opaque `cursor` |
| Counting | `.count()`, typed as `number` |
| Aggregates | `.aggregate({ groupBy, sum, avg, min, max })` on one type, typed from the spec. See below |
| Single document | `.byId(id)` and `.first()`, typed as `T \| null` |
| Singleton | `vandra.singleton('settings')`, typed as `T \| null`. Takes a locale for localised singletons |
| Locale | `.locale('de')`, with optional `fallback` and `includeFallback` |
| Perspective | `.perspective('published' \| 'draft')`, default `published` |
| Full text | `.search('term')`, only when the store declares search |

Queries read. They never write.

Strings order by UTF-16 code unit in the fallback engine and by code point in the SQL stores. The two differ only between a character outside the Basic Multilingual Plane, such as most emoji, and one from U+E000 to U+FFFF. Paging within one store is consistent either way.

## Aggregates

`.aggregate()` returns counts and figures over the matching documents of one type instead of the documents: by group, or over the whole set. "Posts per month" is the commonest ask, so a date can be grouped by its year, month or day.

```ts
const perMonth = await vandra
  .from('post')
  .where({ status: 'done' })
  .aggregate({
    groupBy: [{ field: 'publishedAt', by: 'month' }, 'author'],
    sum: ['wordCount'],
    avg: ['rating'],
  })
  .orderBy('count', 'desc')
  .limit(12)

// perMonth: Array<{
//   group: { publishedAt: string | null; author: string | null }
//   count: number
//   sum: { wordCount: number }
//   avg: { rating: number | null }
// }>
// [{ group: { publishedAt: '2026-03', author: 'ada' }, count: 4, sum: { wordCount: 5210 }, avg: { rating: 4.5 } }, ...]
```

In the JSON form it is one more key, `aggregate`, and the rows come back as `items`:

```json
{
  "from": "post",
  "where": { "status": "done" },
  "aggregate": {
    "groupBy": [{ "field": "publishedAt", "by": "month" }, "author"],
    "sum": ["wordCount"],
    "avg": ["rating"]
  },
  "orderBy": [{ "field": "count", "direction": "desc" }],
  "limit": 12
}
```

The rules:

- **One type.** `from` names one type. Aggregates across types and grouping by a referenced document's fields are out of scope ([section 03](03-data-model.md)).
- **What can be grouped by:** a top-level field of the type that is a string, number, boolean, date, datetime, enum or single reference, and `_createdAt` and `_updatedAt`. A reference groups by the id it points at. A localised field, a list, an object and a field inside an object cannot be grouped by. A date or datetime can be `{ field, by }` with `by` one of `year`, `month` and `day`, which gives `2026`, `2026-03` and `2026-03-14`. Datetimes are stored in UTC and are cut in UTC. Without `groupBy` there is one row over every match, with `group: {}`, even when nothing matches.
- **What can be measured:** `sum`, `avg`, `min` and `max` each list top-level number fields that are not localised. `count` is in every row and counts documents.
- **A row** is `{ group, count, sum?, avg?, min?, max? }`. `group` has one key per `groupBy` entry, named by its field. Under `sum` a field with no values is `0`. Under `avg`, `min` and `max` it is `null`.
- **Missing and mistyped values.** A key or a figure reads a value only when it has the field's own JSON type. A document whose field is missing or holds something else, such as a string left in a number field by an older schema, falls in the `null` group of that key and is left out of each figure. The typed builder types a key as `T | null` unless the field is required.
- **Filters, drafts and read rules apply first,** exactly as in a plain query: `where`, `locale` (which versions of a document-localised type are read), `perspective` and `_status`, and the caller's read rules. Nothing a caller cannot read is counted.
- **Order.** `orderBy` names paths into the row: `count`, `group.<field>`, or a measure the query asks for, such as `sum.wordCount`. Groups with a `null` value sort last in both directions, as in a plain query, and ties go by the group keys in `groupBy` order. Without `orderBy`, groups come in the order of their keys.
- **Paging.** `limit` counts groups and is 1000 when not given. `offset` and an opaque `cursor` page as in a plain query. A cursor is tied to the groups and the order it was made for.
- **Not with** `select`, `search`, `count`, `raw`, `richText` or `stega`, which shape or count documents. An aggregate returns none.

The SQL stores run an aggregate as one `GROUP BY` in the database. Every other store, and any query a store hands back, is grouped by core: over its index, which already holds the scalar fields and references that keys and figures read, or over the documents a store with `query` but without `aggregate` returns. The conformance kit checks that both give the same rows. Sums and averages of fractional numbers are computed in double precision on every store, and may differ in their last digits between core and a database.

GraphQL does not expose aggregates in 1.0. The JSON form is the complete query interface, and GraphQL trails it ([section 15](15-interface-freeze.md)).

## Locale

`.locale(code, options)` applies to both kinds of localisation at once.

| | Without `.locale()` | With `.locale('de')` |
| --- | --- | --- |
| A localised field | Returns its whole map: `{ en?: string; de?: string }` | Returns one value: the German one, else the next locale in the fallback chain |
| A reference to a document-localised type | Resolves to the document it points at | Resolves to the German version, found through `_translationKey`, else the next in the chain, else the document it points at |
| A query on a document-localised type | Returns every language version, each with `_locale` | Returns German versions only |

### Fallback and what the types promise

Only the default locale is guaranteed to be complete, because `.required()` on a localised field is enforced for the default locale alone. The fallback rules are designed so that the inferred types stay true to that.

- **Fields fall back to the default locale unless told otherwise.** `.locale('de')` means German, else the default locale. `fallback: ['fr']` puts other locales in between, and the default locale is still tried last. A required localised field is therefore always present, and is typed as `T`.
- **References end at the document they point at.** If no version exists in the requested locale or the chain, the reference resolves to the stored target, which integrity checks guarantee is there. A required reference is therefore never `null`.
- **`fallback: false` turns both off.** The caller gets German or nothing, and the types say so: localised fields become `T | undefined` and references to document-localised types become `T | null`, even when they are required.
- **Lists are strict by default.** A query on a document-localised type returns only the requested locale, so a German blog index does not fill up with English posts. Passing `includeFallback: true` adds, for each document with no German version, its version from the fallback chain. Each result carries `_locale`, so the frontend can tell.

The compiler applies these rules to the result type according to how `.locale()` was called. Setting a locale once on the client (`createClient({ url, locale: 'de' })`) applies it to every query.

## Perspectives and types

Reading drafts is a separate permission from reading published content. See [section 08](08-plugins-and-auth.md).

`.perspective()` does not change the result type. A frontend normally passes a runtime value (`isPreview ? 'draft' : 'published'`) and renders the same components either way, and it would be unworkable for that one line to turn every required field in the site optional.

The cost is that a draft may be missing a required field while it is being written, so preview code can meet an `undefined` the types did not predict. Vandra handles this in three ways:

- In the draft perspective, every returned document carries `_status` (`draft` or `published`) and `_incomplete: true` when it does not yet pass complete validation. A preview layout can show a banner or a fallback for incomplete documents in one place.
- The Studio shows the same validation state beside the preview.
- `.partial()` is available for code that wants strictness. It marks every user field optional, at every depth, while keeping `_id`, `_type` and `_key` required so that unions still narrow.

Production pages are unaffected: the `published` perspective only ever returns documents that passed complete validation.

## The JSON query form

The builder is sugar over a plain JSON structure, which is the actual protocol.

```json
{
  "from": "person",
  "where": { "name": { "contains": "Ada" } },
  "select": {
    "name": true,
    "photo": true,
    "latestPosts": {
      "$referencedBy": {
        "type": "post", "field": "author",
        "select": { "title": true, "slug": true },
        "orderBy": [{ "field": "publishedAt", "direction": "desc" }],
        "limit": 3
      }
    }
  },
  "locale": { "code": "de", "fallback": ["fr"] },
  "limit": 10,
  "perspective": "published"
}
```

`aggregate` returns groups instead of documents (see [Aggregates](#aggregates)). Two more keys change what comes back rather than what is found: `raw: true` returns asset fields as stored, and `stega: true` ends each string an editor wrote with an invisible marker of its document and field, for a preview page's click to edit ([section 09](09-content-lifecycle.md)). The typed builder's result types are the same with or without `stega`; the client sets it from `createClient({ stega: true })`.

Three things follow from this. The HTTP and MCP surfaces accept the same JSON, so an agent writes queries the same way the client does. A store connector receives the JSON and translates what it can into SQL or an API call. And the form is language neutral, so a client for another language needs no parser.

The JSON form is validated against the schema at runtime with the same rules the compiler applies, so an untyped caller gets the same errors as a typed one, only later.

Vandra does not define a string query language. A custom language needs a parser, an editor plugin and a type-level interpreter, and the builder already gives full inference in plain TypeScript.

## One client, every mode

`createClient` takes either a `url` (talks HTTP to a running server) or a `config` (runs core in-process against the store). An in-process client is anonymous unless it is given an actor, so server-side code in an embedded app cannot read drafts or write by accident. `actor: 'local'` is the opt-in for local preview ([section 09](09-content-lifecycle.md)).

```ts
// Static site build: no server, reads content files directly
import config from '../vandra.config'
const vandra = createClient({ config })
```

The query code is identical in both. The in-process form is for server-side and build-time code only, since it imports the server config.

The client also exposes the write operations (`vandra.documents.patch(...)` and so on) with typed inputs, for scripts and for frontends that accept content from users.

## Over HTTP

- `POST /v1/query` takes the JSON form as its body and always works.
- `GET /v1/query?q=` takes the same JSON, with keys sorted and base64url encoded, so that identical queries share one cache entry. The client uses `GET` for published queries under 2 KB and `POST` otherwise. Saved queries referenced by hash are a post-1.0 addition.
- Only the `published` perspective is cacheable. The draft perspective requires the permission to read drafts and is never cached.
- `GET /v1/events` is the change feed: a server-sent event stream of the ids of changed documents that the caller can read, which live preview listens to ([section 09](09-content-lifecycle.md)).

## Caching and freshness

- Responses carry a `Vandra-Cache-Tags` header listing `type:<name>` for every type the query read, including types reached through references, and `id:<id>` for every document returned. A `committed` hook or a webhook can purge a CDN by these tags on publish. Vandra ships no purge call of its own, because each CDN has a different one. The type tag is what makes a list query refresh when a new document is published.
- Responses carry an `ETag`. Where the store exposes a cheap version token (a sequence number in SQL, a change counter in a watched file store), the tag is derived from the query and that token, and a matching `If-None-Match` is answered without running the query. Otherwise the tag is computed from the result.
- The server sets `Cache-Control` from a config value.

## GraphQL

`@vandracms/graphql` is an optional surface that generates a GraphQL schema from the manifest and resolves it through the same query engine. It exists for interoperability with tools and languages that expect GraphQL. It is read-only, with no mutations, and nothing else in Vandra depends on it. It is served from a plugin route and runs every query as the caller. A schema with locales is always read in one locale, the default unless the query names another, so a localised field is a single value. Every field from the schema is nullable in GraphQL, required or not, because a draft may lack a required field and a reference the caller cannot read resolves to null, and a non-null field would turn either into an error that wipes out its parent.
