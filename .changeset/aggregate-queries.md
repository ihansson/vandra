---
"@vandra/core": minor
"@vandra/store-sql": minor
"@vandra/store-sqlite": minor
"@vandra/store-postgres": minor
"@vandra/connector-testkit": minor
"@vandra/client": minor
---

Aggregate queries: `aggregate` in the JSON query form and `.aggregate()` in the typed builder count the matching documents of one type and sum, average, and take the least and greatest of number fields, by group or over the whole set. Groups are a type's own scalar fields, single references, and the year, month or day of a date or datetime. The SQL stores run them as one `GROUP BY` and declare the new optional `aggregate` capability; every other store is grouped by core. The conformance kit checks that every store gives the same rows.
