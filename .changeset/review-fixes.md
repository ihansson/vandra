---
"@vandra/core": patch
"@vandra/store-sql": patch
"@vandra/store-sqlite": patch
"@vandra/store-postgres": patch
"@vandra/studio": patch
---

The SQL stores check `.unique()` once a write's mutations are all applied, not after each, so `vandra import --overwrite` can move a value from one document to another. On Postgres the locks are taken in sorted order, so two writes cannot deadlock, and a refusal names the document that holds the value and points to `vandra check`. Image sizes read on upload follow a JPEG's EXIF orientation, so a photo stored on its side gets its width and height as shown. The Studio's extra measuring on direct uploads is removed: the Studio already measures every image before it uploads it.
