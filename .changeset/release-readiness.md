---
"@vandracms/core": minor
"@vandracms/images": minor
"@vandracms/graphql": minor
"@vandracms/mcp": minor
"@vandracms/i18n": minor
"vandra": minor
---

Every package except `vandra` and `create-vandra` takes `@vandracms/core` as a peer dependency, so a project holds one copy of core. `@vandracms/graphql` takes `graphql` as a peer (`^17.1.0`), and `@vandracms/i18n` needs React and `@vandracms/ui` only for its `/studio` entry. Changelogs ship in every package. The image route, GraphQL and MCP answer only with the error codes core defines. Plugin routes on a local server refuse a write from another origin, with or without a cookie. `vandra export` leaves webhook deliveries out unless `--deliveries` is passed. Source maps carry their sources.
