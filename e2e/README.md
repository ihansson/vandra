# @vandracms/e2e

The end-to-end suite: one project run unchanged in every built mode, and export and import between stores (spec sections 10 and 12). Part of `pnpm check`.

| File                    | What it checks                                                                                                                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/modes.test.ts`    | "The same example project runs unchanged in modes A, C and D": `examples/hosted`, copied, run with `vandra dev`, `vandra start` and its own app                                                                                                                                                |
| `test/m3.test.ts`       | The M3 plugins in every mode: `vandra migrate` before start, GraphQL, a translated type, signed webhooks, roles, the Studio built from `vandra.studio.ts`; in hosted modes OpenID Connect sign-in against a fake provider with roles from its groups. Then `vandra typegen` and `vandra build` |
| `test/releases.test.ts` | Releases in the hosted modes C and D: three documents that reference each other in one release, refused one at a time, previewed with one link signed by `VANDRA_PREVIEW_SECRET`, and published together                                                                                       |
| `test/parity.test.ts`   | "`vandra export` from any store followed by `vandra import` into any other produces identical query results": memory, files, SQLite, Postgres                                                                                                                                                  |

The modes themselves are defined once, in `test/modes.ts`. Every mode runs a copy of the example with only the environment changed, as child processes of the built CLI, so run `pnpm build` (or `pnpm turbo run build --filter=@vandracms/e2e^...`) first. Modes C and D start from an export of the example's `content/` imported into the database, which is how spec section 10 moves a project from A to C. Then the same suite runs over HTTP: published reads with `ETag`s and cache tags, drafts kept out of published reads until publish, an upload published with the page that uses it, a stale revision refused, an agent creating and publishing through MCP over HTTP, OpenAPI, the Studio, and for hosted modes what an anonymous caller or a wrong token may not do.

Postgres runs on PGlite in the parity test. Set `VANDRA_TEST_POSTGRES_URL` to a server, as CI does, to also run modes C and D on Postgres (each in a new database, dropped afterwards) and the parity test on that server.

## Choices

1. **The example is one project, `examples/hosted`, not one per mode**, since the criterion is that one project runs unchanged. `DATABASE_URL` picks the store: unset is local files, `postgres://` is Postgres, anything else an SQLite path.
2. **Mode D is a plain Node app**, not Next.js, so the suite starts it in a second and it shows the whole mount. The Next.js route handler is in the example's README and the docs.
3. **Hosted modes authenticate with a static `write` token from the environment** (`VANDRA_ADMIN_TOKEN_HASH`), because a new server has nobody signed in who could make one. GitHub sign-in is not exercised here; `@vandracms/auth-github` tests it against a fake GitHub.
4. **The tests in a mode share one server and run in order**, as a person's session would: the draft made in one test is the page later tests edit.
5. **`_rev` is left out of the parity comparison**, since each store assigns its own. Everything else must match, `_createdAt`, `_updatedAt` and `_updatedBy` included.
6. **The OpenID Connect provider is `@vandracms/auth-oidc`'s own fake** (`packages/auth-oidc/test/fake-oidc.ts`), served on a port of its own, since the servers under test are other processes. Its tokens are really signed, so the plugin checks them as it would a real provider's. The cookies drop `Secure` (`OIDC_INSECURE_COOKIES=1` in the example) because everything is on http://127.0.0.1.
7. **The migration is written into the copy by the test**, not kept in the example, so running the example by hand never changes its content.
