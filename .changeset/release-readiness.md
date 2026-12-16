---
"@vandra/core": minor
"@vandra/images": minor
"@vandra/graphql": minor
"@vandra/mcp": minor
"@vandra/i18n": minor
"vandra": minor
---

Every package except `vandra` and `create-vandra` takes `@vandra/core` as a peer dependency, so a project holds one copy of core. `@vandra/graphql` takes `graphql` as a peer (`^17.1.0`), and `@vandra/i18n` needs React and `@vandra/ui` only for its `/studio` entry. Changelogs ship in every package. The image route, GraphQL and MCP answer only with the error codes core defines. Plugin routes on a local server refuse a write from another origin, with or without a cookie. `vandra export` leaves webhook deliveries out unless `--deliveries` is passed. Source maps carry their sources.
