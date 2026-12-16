---
"vandra": patch
---

`vandra import` makes the files of published assets public on an asset store that keeps new files private until they are published (`assets-fs`, `assets-s3`, the Vercel Blob store). Before, images that were public before a move stayed private after it. Files used only by drafts stay private.
