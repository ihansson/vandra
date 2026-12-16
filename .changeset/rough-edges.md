---
"@vandra/core": patch
"@vandra/studio": patch
"@vandra/ui": patch
"@vandra/images": patch
"@vandra/store-fs": patch
"@vandra/assets-fs": patch
"vandra": patch
---

Rough edges found while building the starter kits:

- A selection may name `_key` and `_type` of a list item or union member (`blocks: { hero: { _key: true, heading: true } }`). They were always returned; the types and the query check now accept them too. Adds to the select types in core's `api.md`. The `api.md` of ui (its CSS) and of vandra (`describePath` beside `describeError` in the CLI's io module) change with the fixes below.
- The Studio titles a singleton with no title-like field by its type ("Site style"), not "Untitled".
- A write by a system actor (`system` or `system:<name>`, such as a webhook) no longer shows as someone "also editing" in the Studio.
- Read-only text fields look locked: surface background, dashed border, no hover.
- The drafts screen keeps each row's checkbox on the row's line.
- `vandra check` and `vandra publish` name list items in a path by key (`links[k1].label`) instead of `[object Object]`.
- `@vandra/store-fs` and `@vandra/assets-fs` mark their run-time paths for Turbopack, so a Next.js build no longer warns that it traces the whole project.
- `@vandra/images`: `diskCache` makes its folder again if it was deleted while the server runs, and a cache that cannot write no longer fails the image.
