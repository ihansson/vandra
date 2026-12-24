---
"@vandracms/core": patch
"@vandracms/store-sql": patch
"@vandracms/store-sqlite": patch
"@vandracms/store-postgres": patch
"@vandracms/store-fs": patch
"vandra": patch
---

Publishing many documents at once on the SQL stores is fast again: the check of `.unique()` values inside a write reads the table once per unique field, where it read it once per document, and core's own check before a large publish reads each type once. A migration that would give two documents the same unique value is refused, in the dry run too, and one that swaps two values is allowed. `vandra check` and `vandra migrate --status` write nothing again, so they work on a checkout that cannot be written to.
