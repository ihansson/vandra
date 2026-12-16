---
"@vandra/comments": minor
"@vandra/core": minor
"@vandra/studio": minor
"@vandra/server": patch
"@vandra/ui": patch
"vandra": minor
---

Comments: `@vandra/comments` adds threads on a document or a field, with replies, resolving and mentions, and a Comments view, header count and field markers in the Studio. Studio plugins can now add field markers; document views, badges and markers get `version`; an operation can tell the change feed about a document with `ctx.changed()`; and `vandra export --comments` keeps comment threads, which export now leaves out.
