# RFC 0002: Aggregate queries

- Status: implemented, 16 December 2026
- Affects: the JSON query form, the store interface (`StoreCapabilities`, `StoreQueryResult`), `@vandracms/core`, `@vandracms/store-sql`, `@vandracms/connector-testkit`
- Spec: section 05 (Aggregates), section 06 (store interface, SQL stores), section 03, section 12

## Summary

Aggregate queries were moved into 1.0 (section 12). They add to the JSON query form, which 1.0 freezes, so they were settled before the freeze. This RFC records the shape and why. Section 05 has the full rules.

## The form

One more key on a query, `aggregate`:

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

The answer is the usual `{ items, cursor? }`, with each item a row:

```json
{
  "group": { "publishedAt": "2026-03", "author": "ada" },
  "count": 4,
  "sum": { "wordCount": 5210 },
  "avg": { "rating": 4.5 }
}
```

## Choices

- **A key on the existing query, not a new route or operation.** Filters, locale, perspective, `_status`, read rules, caching by `GET`, and the pushdown path to a store all apply unchanged. `QUERY_FORM_VERSION` stays 1, since nothing that was valid changes meaning.
- **Keys under `group`, figures under their measure.** A field called `count` or `sum` cannot collide with a figure, and `orderBy` names paths into the row (`count`, `group.author`, `sum.wordCount`) with no special cases.
- **Grouping by a type's own top-level scalars and single references, and dates by year, month or day.** "Posts per month" is the commonest ask. Weeks, time zones other than UTC, localised fields, nested fields and a referenced document's fields were left out; each can be added later as a new value without changing what exists. Aggregation across types stays out of scope (section 03).
- **A value counts only when it has the field's JSON type**, the rule filters already follow, so core and the SQL stores agree on content left over from an older schema.
- **One row without `groupBy`, even over nothing**, as SQL gives, with `sum` `0` and the other figures `null`.
- **Groups are paged with `limit`, default 1000, and an offset cursor** that core and the SQL stores write the same way.
- **An optional capability, `aggregate`.** A store that declares it answers with `groups`. One that does not is never sent the key: core asks `query` for the documents or reads its index, and groups them. Stores written before this need no change, and the conformance kit accepts a capability set without it.
- **GraphQL does not expose aggregates yet.**
