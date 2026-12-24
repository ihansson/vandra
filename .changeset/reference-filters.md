---
"@vandracms/core": patch
"@vandracms/store-sql": patch
"@vandracms/store-sqlite": patch
"@vandracms/store-postgres": patch
---

On the SQL stores, a filter through a reference (posts whose `author.name` is Ann) and most queries made with a preview link are now answered by the database. Both used to list every document in the store, again after each write. Core still answers from its index when more than 1,000 referenced documents match, and, for a preview link, when the query searches, filters on `_status`, or asks for fallback versions of a type localised by document.
