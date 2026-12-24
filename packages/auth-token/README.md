# @vandracms/auth-token

API and agent tokens for Vandra (spec sections 07, 08 and 10). A token has an action scope, `read`, `draft` or `write`, and optionally a list of document types it is limited to. Tokens are stored hashed, and new tokens default to `draft`.

```ts
// vandra.config.ts
import { tokenAuth } from '@vandracms/auth-token'
export default defineConfig({ schema, store, plugins: [tokenAuth(), githubAuth({ ... })] })

// schema.ts
import { tokenSchema } from '@vandracms/auth-token/schema'
export default defineSchema({ types, plugins: [tokenSchema()] })
```

A caller sends `Authorization: Bearer vat_<id>_<secret>`. The actor is `token:<id>`, kind `agent`, with `claims.scope` and `claims.types`, which the default access policy reads.

| Operation          | What it does                                                       |
| ------------------ | ------------------------------------------------------------------ |
| `authToken.create` | `{ name, scope?, types?, expiresInDays? }` → the token, shown once |
| `authToken.list`   | Every token, revoked ones included, never the hash or the token    |
| `authToken.revoke` | `{ id }`. The token stops working at once. The record stays        |

All three need the permission `authToken.manage`, and only a person can run them, never a token of any scope.

From a terminal, `vandra token create --name "Build server" --scope read`, `vandra token list` and `vandra token revoke <id>` call them as the local actor against the configured store. `create` prints the token alone on stdout, once.

In the Studio, the plugin's third half adds an "API tokens" screen to the rail: the tokens there are, a form that makes one and shows it once, and a button that revokes one after asking. The screen needs `authToken.manage`, so the Studio shows it only to people who hold that permission.

```ts
// vandra.studio.ts
import { tokenStudio } from '@vandracms/auth-token/studio'
export default defineStudio({ plugins: [tokenStudio()] })
```

The screen calls the same three operations, so the server decides who may use it. It needs `react` and `@vandracms/ui`, which a project with a `vandra.studio.ts` already has, and never imports `@vandracms/studio`.

Tokens from the config, for a store you cannot write to or a token kept in the environment:

```ts
tokenAuth({
  stored: false,
  tokens: [{ id: 'ci', name: 'CI', hash: process.env.CI_TOKEN_HASH!, scope: 'read' }],
})
```

`hashToken(token)` makes the hash, and `newToken('ci')` a token for that id.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md) and [section 10](../../spec/10-deployment-modes.md). Where the two differ, the specification is right and this list has a bug.

1. **Tokens are documents of the plugin's own type, `authToken.token`**, so they live in whatever store the site uses and need no second database. The schema half has to be listed in `schema.ts`, and the host's startup error names the import when it is missing.
2. **Nobody but the plugin reads or writes token documents through `documents.*`.** Its access rules refuse the type to every actor except `system:auth-token`, so tokens are absent from the schema, queries, the Studio and tool lists. The plugin's operations write through the operation context, which runs no hooks, so a webhook never sees a hash.
3. **The format is `vat_<id>_<secret>`.** The id names the document, so a request costs one lookup by id on any store. The secret is 32 random bytes in base64url. Ids hold no `_`, so the token parses without ambiguity. The `vat_` prefix also lets secret scanners find leaked tokens.
4. **The hash is SHA-256 of the whole token, written `sha256:<hex>`**, compared in constant time. A slow password hash buys nothing against 256 random bits and would cost every request.
5. **Every refusal has one message**, whether the token is malformed, unknown, wrong, revoked or expired. An unknown id is still hashed, so its timing matches a wrong secret. A malformed token is refused at once, since the format is public.
6. **A bearer token that does not start with `vat_` is passed to the next plugin**, and a `vat_` token that fails stops the chain (core decision 10). Tokens are never read from the query string.
7. **Tokens cannot manage tokens.** `authToken.manage` is granted to people by the default policy, which would also grant it to `write` tokens, so the operations themselves refuse any actor that is not a person or carries a scope. A leaked write token cannot mint a longer-lived one.
8. **The plugin applies the `types` limit in its own access rules too, for every actor that carries one**, preview tokens made from a typed token included. Core now applies `claims.types` to every read and write whatever the access plugins say, so this is a second check, kept so the plugin is safe on its own.
9. **Revoking keeps the document** with `revokedAt`, so history can still name the token. Revoking twice is not an error.
10. **Expiry is optional**, set in whole days at creation, from 1 to 3650.
11. **Static tokens are checked before stored ones**, and a static id that matches a stored one wins. `stored: false` removes the operations and the need for the schema half.
12. **`resolveActors` names `token:<id>` actors by the token's name.**
13. **No "last used" time is recorded**, since it would mean a write on every request.
14. **Nobody hands out more than they hold.** A `read` token needs the creator to hold `documents.read`, `draft` also the draft permissions, and `write` also `documents.publish` and `documents.delete`. A typed token needs the creator to read those types. Rules per type or per owner cannot be checked by permission, so the token also stores the roles its creator held, as the access policies name them, and carries them in `claims.roles`. A role plugin then holds the token to the same rules as the person, within its scope. An access plugin of your own that decides by actor id, and does not say which roles an actor has, must decide about `token:<id>` actors itself.
15. **The token screen's words are a catalogue** (`AUTH_TOKEN_ENGLISH`, keys `auth-token.*`), given to the Studio as the plugin's `strings`. `describeState` and `problemOf` take the Studio's `t` and default to English. The scopes are shown by name ("Read", "Draft", "Write", keys `auth-token.scopeName.*`) under the heading "Scope"; the API still takes `read`, `draft` and `write`.
16. **Dates are the Studio's locale's medium date, and the maker is a name.** The screen asks `actors.resolve` for the makers' ids once per load and shows the id where no name comes back, as history does. `describeState` takes a date writer and defaults to the ISO day outside a Studio.
17. **Revoke is a quiet button in each row**, named with the token's name for screen readers, and it asks first. The red is kept for the button in that question.
18. **The token tool names `authToken.manage` as its permission**, so the Studio leaves it off the rail for everyone else instead of drawing a refusal over an empty form.
