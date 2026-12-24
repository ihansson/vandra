# @vandracms/graphql

An optional, read-only GraphQL surface (spec section 05, "GraphQL"). The GraphQL schema is generated from the Vandra schema's manifest, and every query is answered by the same query engine as `/v1/query`, as the same actor. Access rules, the permission to read drafts, locales and the reference depth limit all apply exactly as on the HTTP and MCP surfaces. It exists for tools and languages that expect GraphQL. Nothing else in Vandra depends on it, and the JSON query form stays the one query interface.

```ts
// vandra.config.ts
import { graphql } from '@vandracms/graphql'

export default defineConfig({
  schema,
  store,
  plugins: [tokenAuth(), graphql()],
})
```

The endpoint is `/plugins/graphql`, relative to where the server is mounted.

```graphql
{
  allPost(
    where: { publishedAt: { lte: "2026-12-15T00:00:00Z" } }
    orderBy: [{ field: publishedAt, direction: DESC }]
    limit: 10
  ) {
    count
    items {
      title
      author {
        name
        photo {
          url
          alt
        }
      }
      blocks {
        __typename
        ... on Post_Blocks_Hero {
          heading
          image {
            url
          }
        }
        ... on Post_Blocks_TeamList {
          members {
            name
          }
        }
      }
      latestComments: referencedByCommentPost(limit: 3) {
        text
      }
    }
  }
}
```

Each root field is one call to the engine, whatever it selects: references, unions and reverse lookups below it are part of that one query.

## The schema

For a type `post`:

| GraphQL                                               | What it is                                                                                                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type Post implements VandraDocument`                 | The document, with `_id`, `_type`, `_rev`, `_createdAt`, `_updatedAt`, `_updatedBy`, its fields, and `_locale` and `_translationKey` when it is localised per document |
| `post(id:)`                                           | One document, or null when it does not exist, is of another type, or cannot be read                                                                                    |
| `allPost(where:, orderBy:, limit:, offset:, cursor:)` | A page: `{ items, count, cursor }`. `count` is only computed when selected                                                                                             |
| `settings`                                            | A singleton has one field and no list                                                                                                                                  |
| `documentById(id:)`                                   | Any document, as `VandraDocument`                                                                                                                                      |
| `referencedByPostAuthor`                              | On every type `post.author` can point at: the posts that point here, with `where`, `orderBy` and `limit` (default 20), and `referencedByPostAuthorCount`               |

Every read takes `perspective: PUBLISHED | DRAFT`, and, when the schema has locales, `locale`, `fallback` and (lists) `includeFallback`.

Fields map like this:

| Vandra                        | GraphQL                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `number`, `boolean` | `String`, `Float`, `Boolean`                                                                                                                                               |
| `datetime`, `date`            | `DateTime`, `Date`, both ISO strings                                                                                                                                       |
| `enum`                        | An enum `Post_Status`, or `String` when a value is not a valid GraphQL name, such as `in-progress`                                                                         |
| `object`                      | An object type `Post_Seo`                                                                                                                                                  |
| `array`                       | A list of required items                                                                                                                                                   |
| `union`                       | A union `Post_Blocks` of `Post_Blocks_Hero`, ... Each member has `_key` and `_type`                                                                                        |
| `reference` to one type       | That type. To several: a union such as `PersonOrOrganisation`                                                                                                              |
| `asset`                       | `ResolvedAsset` (`url`, `mimeType`, `width`, `height`, `lqip`, `alt`, `crop`, `hotspot` and the schema's `assetFields`), or `Post_Cover` when the field has per-use fields |
| `richText`, `json`            | `JSON`. Rich text is Portable Text as stored                                                                                                                               |

Type names are the Vandra name in PascalCase (`seo.page` becomes `SeoPage`). Nested types take the path joined by `_`. When two names meet, such as a type `postList` and the list type of `post`, the schema refuses to build and names both.

`printGraphQLSchema(schema)` returns the schema as SDL for code generators, and `graphqlSchemaOf(schema)` returns the `GraphQLSchema`.

## Filters and order

`where` mirrors the JSON form: `{ title: { contains: "x" } }`, `{ tags: { contains: "news" } }`, `{ author: { name: { eq: "Ada" } } }` (through a reference, one level deep), and the combinators `_and`, `_or` and `_not` (GraphQL names cannot start with `$`). Operators are typed per field kind, so an operator the engine would refuse is a validation error before the query runs. `orderBy` takes `{ field, direction }`, where `field` is an enum of the type's sortable fields plus `_id`, `_createdAt` and `_updatedAt`.

## HTTP

The endpoint follows [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/):

- `POST` with an `application/json` body `{ query, variables, operationName }`, or `GET` with the same in the URL.
- A client that accepts `application/graphql-response+json` gets that media type, with 400 for a request that does not parse or validate. Others get `application/json` and 200.
- Wrong credentials are 401, other methods 405, other content types 415, bodies over `maxBodySize` 413.
- Responses carry `Cache-Control: no-store`.

## Options

| Option          | Default         |                                                                                 |
| --------------- | --------------- | ------------------------------------------------------------------------------- |
| `introspection` | `true`          | Answer introspection queries                                                    |
| `maxDepth`      | 12              | How deep a selection may nest. Introspection fields are not counted             |
| `maxTokens`     | 5000            | Parser token limit, and the most selections with every fragment written out     |
| `defaultLimit`  | 100             | The page size of a list with no `limit`                                         |
| `maxLimit`      | 1000            | The largest `limit`                                                             |
| `maxBodySize`   | 100 KB          |                                                                                 |
| `onError`       | `console.error` | Told about errors that are not core's. The response says only "Internal error." |

Errors from core keep their code in `extensions.code` (`invalid_query`, `forbidden`, ...), with `extensions.queryPath` when the engine names a path.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 05](../../spec/05-queries.md). Where the two differ, the specification is right and this list has a bug.

1. **The dependency is `graphql` (graphql-js), pinned exact.** It is MIT licensed, has no dependencies, and is the reference implementation.
2. **A schema with locales always reads in one.** Without `locale` the default locale is used, so a localised field is a single value and its GraphQL type can say so. Lists of a type localised per document show the default locale's versions. `post(id:)` on such a type reads the document in its own locale unless `locale` is given.
3. **Every field of the schema is nullable, required or not.** A draft may be missing a required field, and a reference the actor cannot read resolves to null, so a non-null field would turn either into an error that wipes out its parent. System fields are non-null.
4. **Lists default to 100 items and refuse more than 1000.** The JSON form has no default limit, and an open GraphQL endpoint should not return a whole table by default.
5. **Responses are not cached.** The JSON surface's cache tags and ETags are not reproduced. A published `GET` could be cached later, keyed on the query.
6. **No mutations or subscriptions.** The spec makes the surface read-only. Writes go through the operations on HTTP, MCP or the client.
7. **Rich text is returned as stored**, as `JSON`. References inside it are not resolved, since GraphQL cannot select into a JSON value. A query that needs them uses `/v1/query`.
8. **Reverse lookups exist only for top-level reference fields** (and top-level lists of references), as in the JSON form's `$referencedBy`.
9. **No aggregates in 1.0** (spec section 15). Counts and sums by group are in the JSON form's `aggregate`; GraphQL trails the JSON form and may gain them in a minor release.
