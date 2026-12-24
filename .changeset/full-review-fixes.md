---
"@vandracms/core": minor
"@vandracms/connector-testkit": minor
"@vandracms/auth-token": minor
"@vandracms/access-roles": patch
"@vandracms/graphql": patch
"@vandracms/schedule": patch
"@vandracms/store-sql": patch
"@vandracms/store-sqlite": patch
"@vandracms/store-postgres": patch
"@vandracms/store-fs": patch
"@vandracms/store-memory": patch
"@vandracms/webhooks": patch
"@vandracms/comments": patch
"@vandracms/releases": patch
---

Three small events no longer take a server down: a GraphQL query whose fragments multiply is refused at once, a Postgres connection that drops is replaced, and a schedule that comes due while the store cannot be read is tried again a minute later. An API token now carries the roles of whoever made it, so rules per type and per owner hold for the token too, and a token whose roles are no longer defined can do nothing. On the SQL stores the history of a deleted document is dropped after 30 days, until when it can be restored, thinning works where each process lives for one write, and a plugin's own records (webhook deliveries, schedules, releases, comment threads) stay out of history through the new write option `history: false`.
