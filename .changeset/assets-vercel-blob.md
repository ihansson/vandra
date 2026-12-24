---
"@vandracms/assets-vercel-blob": minor
---

Vercel Blob: `@vandracms/assets-vercel-blob` keeps uploads in a Vercel Blob store, public or private. Drafts wait in a second, private store (or under `staging/` in a private one) until a document that uses them is published. The Studio uploads straight to Blob through a presigned URL scoped to one path, size and type, and the server checks each direct upload's SHA-256 before it counts. A private store's files are served through signed, expiring URLs.
