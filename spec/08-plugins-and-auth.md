# 08. Plugins, logins and access

A plugin is a package that extends Vandra in up to three places: the schema, the server and the Studio. Logins, roles, workflows, custom fields and Studio additions are all plugins.

## Three entry points

Each place a plugin extends has its own entry point and is wired in its own file. This is what keeps server secrets out of the browser and server code out of a frontend's types.

| Half | Entry point | Wired in | May contain |
| --- | --- | --- | --- |
| Schema | `vandra-plugin-x/schema` | `schema.ts` | Field types and document types. No server code |
| Server | `vandra-plugin-x` | `vandra.config.ts` | Auth, access rules, hooks, operations. May read secrets |
| Studio | `vandra-plugin-x/studio` | `vandra.studio.ts` | React components: inputs, views, tools; palette commands |

Most plugins have one or two halves. A login provider is server-only. A colour picker is schema plus Studio. If a server half needs a schema half that is missing from `schema.ts`, the server stops at startup with an error that names the import to add.

```ts
// vandra-plugin-github-auth: server half only
import { definePlugin } from 'vandra'

export const githubAuth = (opts: { clientId: string; clientSecret: string }) =>
  definePlugin({
    name: 'auth-github',
    auth: {
      login: { label: 'Sign in with GitHub', start: '/auth/github/start' },
      routes: { '/auth/github/start': startLogin, '/auth/github/callback': handleCallback },
      async authenticate(request) {
        /* return an Actor, or null to let the next auth plugin try */
      },
      async resolveActors(ids) {
        /* return names and avatars for the given actor ids */
      },
    },
  })
```

A login that works by redirect needs no Studio code at all. The server lists its login methods through the `system.info` operation, and the Studio renders a button for each from the label and start URL. A login may also name a `logout` route, among its own, that ends the session when sent a POST; the Studio's account menu then offers Sign out. Both first-party logins name one.

## Server extension points

| Point | What a plugin provides | Example |
| --- | --- | --- |
| `auth` | Turn a request into an actor. Optional routes, a login entry, actor lookup | GitHub, Google, Facebook, passkeys, a shared password |
| `access` | Read filters and write rules. See below | Role based access, per-type editors, read-only agents |
| `hooks` | `before`, `after` and `committed` functions on any operation | Webhooks, rebuild triggers, audit log, slug generation |
| `operations` | New named operations, exposed on HTTP and MCP automatically | `seo.audit`, `translate.field` |
| `routes` | HTTP routes of the plugin's own, under `/plugins/<plugin name>/` | A GraphQL endpoint, a receiver for another service's webhooks |
| `setup` | A check that runs once when the host is built | A role plugin checking that every permission it names exists |

Plugins run in the order they appear in the config. A `before` hook can change an operation's input or reject it. An `after` hook can observe the result but cannot change what was written.

### Hooks

- **`committed` is the durable event hook.** It runs once for each document a call changed, after the store has the write, with the document's draft and published copies before and after. It also runs when the operation fails after writing, so no committed change goes unreported. The call resolves only once every `committed` hook has returned, so a hook that records the event in an outbox or a queue has done so before the caller hears back. A hook that throws is reported and the write stands. Each hook is told which of the call's changes it is being given and how many there are, so it can gather them into one piece of work.
- **`after` is for observing a result.** It does not run when the operation fails, so it is not the place to forward events. Webhooks are built on `committed`.
- **Hooks get the core instance and `waitUntil`.** A hook can read and write through core as an explicit actor, such as the plugin's own, and `waitUntil(promise)` keeps work going after the response where the platform allows it.

### Routes

- **A plugin's routes live under `/plugins/<plugin name>/`**, and a login's under `/auth/`. Namespacing by plugin name means two plugins cannot collide and no plugin can shadow the API, MCP or the Studio. A path ending in `/*` matches everything below it.
- **A route can ask who is calling.** `context.authenticate(request)` finds the actor exactly as for an operation, so a route such as GraphQL runs operations as the caller.
- **The cookie rules of [section 10](10-deployment-modes.md) apply to plugin routes.** A request that changes something, carries a cookie and has no `Authorization` header must come from an allowed origin, or the host rejects it before the route runs. A request without a cookie, such as a webhook from another server or an OAuth callback, is not affected.

### Setup

`setup` runs once the host is built, with core, the mode and every plugin. It throws to refuse startup and does not return a promise, because startup does not wait.

## Authentication

Core ships no login. It defines the actor shape and the order in which auth plugins are consulted, and nothing else. Anyone can publish a plugin for any provider, and the project does not need to approve it.

- **Local mode needs no auth plugin.** The server binds to the loopback interface, checks the `Host` header of every API call, and the actor is the local git user, by name and never by email.
- **A refused credential stops the chain.** A plugin that recognises a credential and rejects it ends the request. Only a plugin that does not recognise the request passes it on. Plugins cannot issue the actor ids core reserves.
- **`system.info` lists the logins and names the caller.** It needs no permission and never returns claims. An anonymous caller is not told which server plugins are installed.
- **Hosted mode refuses to start without at least one auth plugin**, unless the config sets `auth: 'none'` explicitly, which means read-only and not open. An open CMS on the public internet should never be the result of a forgotten line.
- **API and agent tokens are provided by a first-party plugin**, `@vandracms/auth-token`, because every hosted deployment needs machine access. A token has an action scope (`read`, `draft` or `write`) and optionally a list of document types it is limited to. Only `draft` and `write` tokens can read drafts.

The project maintains three reference auth plugins as worked examples: token, GitHub OAuth and generic OIDC. Every other provider is for the community to build.

### Sessions

Sessions are the auth plugin's business. Core offers one helper for signed session cookies, `sessionCookie`, so that plugin authors do not each write their own. The session is held in the cookie itself and nothing is stored on the server. The helper sets `HttpOnly`, `Secure` and `SameSite=Lax`, and the server enforces the request rules in [section 10](10-deployment-modes.md) for any request authenticated by cookie.

- **A session lasts 7 days by default**, in the helper and in both first-party logins, with no sliding renewal.
- **Who may sign in is checked at sign-in only.** The session carries a fingerprint of the login's rules, so changing them, or rotating the secret, signs everybody out.
- **One person can be signed out.** Each first-party login has a `signOut` operation (`authGithub.signOut`, `authOidc.signOut`) that writes a time to the person's account document. A session that began at or before it is refused. Reading a session therefore costs one read by id, which a server may keep for up to a minute, so another instance can take that long to follow. This is how someone who has left is removed without signing everybody out.
- **Sign-out by the person themselves is a `POST` from the same origin** and ends the Vandra session only, not the one at the provider.

### The reference logins

`@vandracms/auth-github` and `@vandracms/auth-oidc` follow the same rules, and a community login should too.

- **`allow` is required and needs at least one rule.** Under the default policy anyone who signs in can do everything, and a public provider signs in anyone in the world.
- **The flow is the authorization code flow with `state` and PKCE**, and for OpenID Connect a nonce and the RFC 9207 issuer check. The `state` and verifier live in a second short signed cookie that is cleared on every callback and is never accepted as a session.
- **The provider's tokens are used during the callback only, then revoked** where the provider allows it. Nothing secret is stored, so a stolen store or export gives no access to the provider.
- **One account document per person, of the plugin's own type**, holds the public profile so history can show names and avatars without calling the provider. Only the plugin reads or writes it.
- **The actor id is namespaced by provider**: `github:<user id>`, or `<provider>:<sub>` for OpenID Connect.
- **`return` is honoured only for a path on this server or a URL on the same origin**, so the start route is never an open redirect. The callback URL is worked out from the request unless `callbackUrl` is set, which a proxy that changes the host needs.

### Tokens

`@vandracms/auth-token` keeps tokens in the site's own store.

- **A token is a document of the plugin's own type**, hidden from every other actor, so it needs no second database, and no query ever returns a hash. A webhook leaves out every plugin's own types unless an endpoint names one. A `committed` hook is the server owner's own code and is handed every document a call wrote, token documents included, as it could read them from the store anyway.
- **The format is `vat_<id>_<secret>`.** The id names the document, so a request costs one lookup by id. Only the SHA-256 hash of the token is kept, which is right for 256 random bits. Every refusal has one message, and a token is never read from the query string.
- **Tokens cannot manage tokens, and nobody hands out more than they hold.** Only a person creates, lists or revokes them, and a token's scope and types cannot exceed its creator's. It carries the roles its creator held when they made it, so a role plugin's rules per type and per owner apply to it as well. A token whose roles are no longer defined holds nothing.
- **A token's `types` limit is part of the credential.** Core applies it to every read and write before asking any access policy, so an access plugin cannot widen a token.
- **`vandra token create`, `list` and `revoke`** run those operations from a terminal, as the local actor against the configured store ([section 11](11-packages-and-repository.md)). The plugin's Studio half, `tokenStudio()` from `@vandracms/auth-token/studio`, adds an "API tokens" screen that does the same. A new token is shown once on either.

## Access control

An access policy has two parts, because reading and writing need different shapes of rule.

```ts
access: {
  // Reads: may this actor read this type at all, and if so, which documents?
  read(actor, type, { perspective }) {
    if (perspective === 'draft' && actor.claims.role === 'viewer') return false
    if (type === 'formSubmission') return actor.claims.role === 'admin'
    if (actor.claims.role === 'contractor') return { owner: actor.id }   // only their own documents
    return true
  },
  // Writes: may this actor run this operation on this document?
  write(actor, operation, doc) {
    if (operation === 'documents.publish') return actor.claims.role !== 'author'
    return true
  },
}
```

- `read` is told which perspective is being read, so a policy can treat drafts and published content differently.
- `read` returns `true`, `false` or a filter in the query `where` form. Core merges the filter into every query, count, lookup by id and reference expansion **before** the query runs. Page sizes, counts and cursors are therefore always correct, and a store that executes the query enforces the rule itself. A referenced document the actor cannot read resolves to `null`.
- `write` sees the actor, the operation and the affected document, both as stored and as proposed. Rules such as "authors can edit only their own documents" are written here.
- Several access plugins combine by intersection: a request must pass all of them.
- **Every write also needs `documents.readDrafts`, and nobody writes what they cannot read.** This is what makes "no draft through any operation" true by construction. One consequence: a token that only creates documents, such as form submissions from a frontend, needs the draft permission too, which a roles plugin can narrow by type.
- **Anonymous callers cannot read the schema**, and a type an actor cannot read is absent from the schema they get and returns no rows instead of an error.

With no `access` plugin, the default policy is:

| Actor | Can do |
| --- | --- |
| Unauthenticated | Read published content |
| A preview link | The above, plus the one draft it was made for |
| Any authenticated person | Everything |
| Token with scope `read` | Read published content of its types |
| Token with scope `draft` | The above, plus read and write drafts |
| Token with scope `write` | The above, plus publish, unpublish and delete |

That default suits a single owner or a small trusted team. `@vandracms/access-roles` adds named roles with per-type and per-operation rules.

### Roles

- **An actor's roles are `claims.roles`, a list of names, plus `claims.role`, one name.** Auth plugins put them there and role plugins read them from there. A policy may also say which roles an actor has, for roles it assigns by id.
- **With `@vandracms/access-roles`, a signed-in actor with no role holds nothing**, not even what an anonymous request may do. Adding the plugin therefore turns "every signed-in person can do everything" into "nobody can until given a role". `signedIn: 'public'` gives everyone the anonymous floor.
- **Roles add up per role, not per permission.** A write needs one role that both holds the permission and allows the type, so two roles never add up to more than either. Type rules only narrow what `can` grants.
- **A preview link never carries its issuer's roles.** Outside its own draft it reads what an anonymous request may read, which on a private site with roles is what the `public` role sees and on a private site without them is nothing. Core answers the read rule for a preview link itself, by asking the policies about the anonymous actor, so no policy has to know what a preview link is. A link is likewise told what an anonymous caller is told: not the schema, and not the list of plugins.
- **`system.permissions` answers "what may I do?"** for the caller, and for one document when given its id. `core.permissions()` lists every permission with the operations that need it, which a role plugin checks its grants against at startup. Both are hints for drawing the Studio: every operation still checks when it runs.

### Reading drafts

Reading the draft perspective requires its own permission, `documents.readDrafts`. Being logged in is not enough. This matters on a private site (`publicRead: false`) where ordinary readers log in to see published content: a customer or a viewer is authenticated but must not see unpublished work.

- Core checks `documents.readDrafts` before any draft read, on every surface, and then also applies the `read` rule with `perspective: 'draft'`.
- In the default policy, authenticated people and `draft` or `write` tokens have it. `read` tokens do not. A preview token grants it only for the document it was issued for.
- Role plugins grant it per role. `@vandracms/access-roles` does not grant it to its built-in viewer role.

The server logs at startup whether published content is publicly readable.

## Studio plugins

The Studio itself is described in [section 14](14-studio.md). What matters here is how the Studio half of a plugin reaches the browser.

- **With no Studio plugins**, the Studio is a prebuilt bundle inside `@vandracms/studio`. `vandra dev` and the server serve it as static files with no build step, which is what keeps first run fast.
- **With a `vandra.studio.ts` file**, `vandra dev`, `vandra start` and `vandra build` bundle the Studio with Vite, using that file as the entry point. This is the only way custom React components reach the browser.

```ts
// vandra.studio.ts
import { defineStudio } from '@vandracms/studio'
import { seoStudio } from 'vandra-plugin-seo/studio'
import { BrandColourInput } from './studio/BrandColourInput'

export default defineStudio({
  plugins: [seoStudio()],
  inputs: { 'brand.colour': BrandColourInput },      // keyed by field type name from the manifest
})
```

The Studio matches custom inputs to fields by the field type name in the manifest, so it never imports `schema.ts` or `vandra.config.ts`. A field whose custom input is missing falls back to the input for the core type it is built from.

- **A Studio plugin adds inputs, document views, tools, document actions, header badges, field markers, palette commands and overrides of named slots.** Core defines the contract without React, and `@vandracms/studio` fills in the component type and what a command's `run` is given. The project's own overrides win over a plugin's, and a later plugin's over an earlier one's. A tool or an action may name the permission it needs (`permission: 'authToken.manage'`); the Studio does not offer it to anyone who does not hold it, and for an action whose permission is a document operation's, such as `documents.publish`, not on a document the access rules would refuse.
- **The project's components run on the Studio's copy of React**, by an alias in the build, so there is one React on the page. The generated entry file is written under `node_modules/.vandra/`, and the project's own inputs are matched before a plugin's.
- **Vite and its React plugin are dependencies of `@vandracms/studio`.** A project that adds `vandra.studio.ts` installs nothing more. The cost is that every project installs Vite, used or not.
- **A Studio hint in the schema that names a field the type does not have is a schema error**, like any other ([section 04](04-schema-and-type-inference.md)).

## First-party plugins

| Package | Purpose |
| --- | --- |
| `@vandracms/auth-token` | API and agent tokens with action and type scopes, and an "API tokens" Studio screen |
| `@vandracms/auth-github` | GitHub OAuth login |
| `@vandracms/fields` | Common field types: slug, colour, URL, SEO group. A slug is `a` to `z` and digits by default, and letters of any script with `unicode: true`, stored lowercase and composed (NFC) |
| `@vandracms/auth-oidc` | Any OpenID Connect provider |
| `@vandracms/access-roles` | Named roles and per-type rules |
| `@vandracms/webhooks` | Signed HTTP callbacks on document events |
| `@vandracms/i18n` | Studio translation workflow on top of core localisation |
| `@vandracms/schedule` | Publish or unpublish at a set time ([section 09](09-content-lifecycle.md)) |
| `@vandracms/comments` | Comments on a document or a field, with replies, resolving and mentions ([section 09](09-content-lifecycle.md)) |
| `@vandracms/releases` | A named group of drafts, previewed and published together, now or at a set time ([section 09](09-content-lifecycle.md)) |
| `@vandracms/graphql` | An optional, read-only GraphQL API generated from the schema |

## Plugin conventions

- Community packages are named `vandra-plugin-*`, `vandra-store-*` and `vandra-assets-*`, and carry the `vandra` keyword on npm so the directory can find them.
- A plugin declares the range of core versions it supports as a peer dependency.
- The plugin API is frozen across all three entry points. Each package with a frozen API keeps an `api.md` report of its exports, and `pnpm check` fails when the code and the report differ ([section 11](11-packages-and-repository.md)). First-party plugins are built only on the public API. Since it was frozen it has grown only by additions that leave existing plugins working:
  - For `@vandracms/comments`: field markers for Studio plugins (`markers`, the `marker` slot kind, `FieldMarkerProps`, `useFieldMarkers`, and `markers` handed to a `FieldWrapper` override), `version` for document views, and `ctx.changed(ids)` for an operation to tell the change feed about a document it did not write, with the `{ about: true }` detail that `core.changes` listeners receive for it.
  - For `@vandracms/releases`: `with` on `documents.preview`, for a preview link that shows a set of drafts, with `MAX_PREVIEW_WITH` and the preview actor's `claims.previewWith`.

## Webhooks

`@vandracms/webhooks` sends document events to other servers. How events are recorded and retried is in [section 09](09-content-lifecycle.md).

- **Requests follow Standard Webhooks**, for the body and the signature, so a receiver can verify them with an existing library in any language and a secret can be rotated by signing with both for a while.
- **An endpoint needs a secret, or an explicit `secret: false`** for a URL that is its own secret, such as a deploy hook. Unsigned is never the result of a forgotten line.
- **A signed endpoint gets one request for each changed document. An unsigned one gets one request for each operation**, listing its changes, so publishing twenty documents starts one rebuild. `batch` sets it either way.
