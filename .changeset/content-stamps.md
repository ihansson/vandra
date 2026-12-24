---
"@vandracms/store-fs": minor
"@vandracms/connector-testkit": minor
"vandra": minor
---

The file store no longer writes `_updatedAt` and `_updatedBy` into content files. It keeps them in `.vandra/stamps.json`, against the revision each was written for, so two git branches that edit different fields of one document merge cleanly and local actor ids stay out of committed content. Documents read from the store still carry both. A file changed outside the store gets them from the file, as a hand-written one always did. Files written by earlier versions read as before, and `vandra migrate` (or `store.upgrade()`) moves the fields out of them, pointing drafts at the new published revisions. The conformance kit checks that every store keeps `_updatedAt` and `_updatedBy` as written, also when they are all a write changes.
