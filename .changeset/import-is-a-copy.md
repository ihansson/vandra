---
"vandra": patch
"@vandracms/store-sql": patch
---

The docs now say that `vandra import` copies an archive as it is, without validating it or checking `.unique()` values on any store, and that `vandra check` afterwards lists what does not fit. Earlier notes said the SQL stores checked unique values during an import; they never did.
