---
"@vandracms/core": minor
"@vandracms/studio": patch
"@vandracms/releases": patch
---

Publishing right after typing in rich text now takes the last words along, and what is typed while a publish runs is kept. Putting a text back to its published value no longer removes a document that someone unpublished meanwhile: `documents.discardDraft` takes `ifPublishedRev`, and is refused when that published copy is gone or has changed. A release whose schedule is cancelled or moved on the Scheduled screen says so, instead of waiting for a time at which nothing happens.
