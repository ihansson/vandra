---
"@vandra/core": patch
"@vandra/store-sql": patch
"@vandra/store-sqlite": patch
"@vandra/store-postgres": patch
"@vandra/store-fs": patch
"@vandra/fields": patch
"@vandra/studio": patch
"vandra": patch
---

Fixes from stress-testing four projects. `vandra check` and the dry run of `vandra migrate` check `.unique()` fields with one index per field, so a store of 5,000 documents is checked in seconds rather than minutes. The SQL stores refuse a second published document with the same unique value inside the write's transaction, so two servers on one SQLite file or several on one Postgres database cannot both publish it. An uploaded image without a width and height is measured from its bytes (PNG, JPEG, GIF, WebP) on the server, and in the browser for a direct upload, so crops and hotspots apply. The store upgrade that moves `_updatedAt` and `_updatedBy` out of content files is recorded in history, so the next write is not reported as an outside edit, and `vandra check` and `vandra migrate --status` say when files still need it. A stale `ifRev` patch whose steps state no `expect` says so instead of reporting an overlap, and a URL field holding plain words asks for a full address.
