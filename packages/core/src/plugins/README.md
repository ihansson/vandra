# The plugin host and the config

Spec section 08 and the configuration part of section 02. A plugin extends Vandra in up to three places, each with its own entry point. The halves of one plugin share a `name`.

| Half   | Made with            | Wired in                    | Holds                                                                     |
| ------ | -------------------- | --------------------------- | ------------------------------------------------------------------------- |
| Schema | `defineSchemaPlugin` | `defineSchema({ plugins })` | Document types. Field types are plain `defineFieldType` functions         |
| Server | `definePlugin`       | `defineConfig({ plugins })` | `auth`, `routes`, `access`, `hooks`, `operations`, `setup`                |
| Studio | `defineStudioPlugin` | `vandra.studio.ts`          | `inputs`, `views`, `tools`, `actions`, `badges`, `commands`, `components` |

```ts
// vandra.config.ts
import { defineConfig } from 'vandra'

export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
  plugins: [isProduction && githubAuth({ clientId, clientSecret })],
})
```

`defineConfig` checks and freezes. It opens nothing, so importing the config file is always safe. `createHost(config, { mode })` is what a surface starts from:

```ts
const host = createHost(config, { mode: 'local', localActor })

const actor = await host.authenticate(request) // auth plugins in order, first actor wins
const response = await host.route(request, path) // a plugin's route, or null
const result = await host.core.call(name, input, { actor })
const profiles = await host.resolveActors(ids) // names for history
```

| Piece         | Entry points                                                                   | Source                    |
| ------------- | ------------------------------------------------------------------------------ | ------------------------- |
| Server plugin | `definePlugin`, `ServerPlugin`, `AuthProvider`, `PluginContext`, `pluginActor` | `plugin.ts`               |
| Config        | `defineConfig`, `Config`, `ConfigInput`                                        | `config.ts`               |
| Host          | `createHost`, `Host`, `HostOptions`, `LOCAL_ACTOR`                             | `host.ts`                 |
| Studio plugin | `defineStudioPlugin`, `StudioPlugin`                                           | `studio.ts`               |
| Server info   | the `system.info` operation, `SystemInfo`, `LoginMethod`                       | `../operations/system.ts` |

## What the host checks at startup

Each failure is an `invalid_schema` error that says what to change.

- A plugin listed twice, two plugins reserving one prefix, or two plugins defining one route.
- A server half whose `schema: { import }` is set while no schema plugin of the same name is in the schema. The error quotes the import line to add.
- A server half and a schema half of the same name with different prefixes, or a server plugin taking a prefix that another plugin's schema half holds.
- A hosted server with no auth plugin and no `auth: 'none'`, or `auth: 'none'` together with an auth plugin.
- Whatever each plugin's `setup` checks. It runs last, in config order, with every operation, hook and access rule in place.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../../../spec/README.md), here [section 08](../../../../spec/08-plugins-and-auth.md). Where the two differ, the specification is right and this list has a bug.

### Plugins

1. **The halves of a plugin are matched by `name`.** That is how the host finds the schema half a server half needs, and why the two may share a prefix.
2. **A server half says it needs its schema half with `schema: { import }`**, where `import` is the line to add to `schema.ts`. The spec asks for an error that names the import, and only the plugin author knows it.
3. **A plugin name is lowercase words joined by hyphens**, such as `auth-github`. A prefix is letters and digits starting with a lowercase letter, as in the schema half.
4. **A prefix is only required once a plugin has operations.** A login provider with no operations and no types reserves nothing.
5. **`hooks` is one hooks object or a list of them.** Each takes the plugin's name unless it has its own.
6. **Falsy entries in `plugins` are skipped**, so a plugin can be switched by environment with `condition && plugin()`.
7. **A plugin gets a `PluginContext` with the core instance and the mode.** For its own writes, such as storing an account, it calls operations as `pluginActor(name)`, whose id is `system:<name>`. Under the default policy that actor may do everything.

### Auth

8. **Login routes must be under `/auth/`** (other routes: decision 27), and match the path exactly, for every HTTP method. They can then never shadow the API, MCP or the Studio. Only `auth` has routes. Paths are relative to where the server is mounted, and the server passes the remaining path to `host.route`.
9. **A login's `start` must be one of the plugin's own routes**, and so must its `logout` when it names one (a plain path, not a wildcard). `system.info` passes `logout` on, and the Studio's Sign out sends it a POST.
10. **`authenticate` returns `null` to pass and throws `unauthenticated` to refuse.** A refusal stops the chain, so a wrong token is never retried as another provider's credential and never falls back to anonymous.
11. **The host's mode is an option of `createHost`, not part of the config**, because one config file commonly runs local on a laptop and hosted in production. It defaults to `hosted`, the strict one. A third mode, `in-process`, was added after the decision review (1.5) for `createClient({ config })`: it needs no auth plugin, every request is anonymous, and `@vandracms/server` and `@vandracms/mcp` refuse it, since nothing should serve requests from a host meant for code that passes its own actor.
12. **In local mode a request no auth plugin recognises runs as the local actor**, also when auth plugins are configured. Its id is `local` or starts with `local:`. Core cannot read git config, so the CLI passes the name in `localActor`.
13. **`auth: 'none'` on a hosted server means every request is anonymous.** Under the default policy that is a read-only server for published content. It does not make the server writable by anyone. Setting it together with an auth plugin is an error.
14. **The ids `anonymous`, `system`, `system:*`, `local` and `local:*` are refused from auth plugins**, so a provider cannot hand out an actor that core or another plugin trusts.
15. **`resolveActors` returns a list of `ActorProfile`.** Each auth plugin is asked, in order, for the ids still unknown. A plugin that throws is reported to `onPluginError` and skipped, because a provider being down must not break history. The host answers for the local actor and for `system:<plugin>` itself.
16. **`sessionCookie(options)` is the signed session cookie helper** (M2). The session is the cookie: a JSON value, its issue and expiry times, and an HMAC-SHA256 signature, readable by the browser's owner and by nobody's script. Nothing is stored on the server, so the Studio holds no session of its own and learns who is signed in from `system.info`. The cookie is `HttpOnly`, `Secure`, `SameSite=Lax` and named `__Host-vandra_session`, which makes the browser refuse it from any other host or over http. `secure: false` is there for trying a login over http on localhost and changes the name to `vandra_session`.
    - `read(request)` returns `null` for a cookie that is missing, altered or expired, and never throws, so a login that runs out mid-edit is an anonymous request whose operation fails with `unauthenticated`. The Studio keeps the unsaved steps and asks the person to sign in again.
    - A session lasts 7 days unless `maxAge` says otherwise. There is no sliding renewal: a plugin that wants one issues a new cookie from `authenticate`'s caller, or simply on each login.
    - A session cannot be revoked one at a time. A plugin that needs that keeps a version on the account document and compares it in `authenticate`. Changing the secret ends every session, and `secret` takes a list so it can be rotated without doing so.
    - The cookie's name is part of what is signed, so a second cookie for an OAuth `state` (`name: 'vandra_oauth'`, `maxAge: 600`) is never accepted as a session.

### Config

17. **The config carries three switches besides the stores and plugins**: `auth: 'none'`, `publicRead` (default `true`) and `origins` (default none). The spec names all three in sections 08 and 10. `origins` is only checked for shape here. Enforcing it is the server's job.
18. **`publicRead: false` is enforced as an access policy** that grants nothing to the anonymous actor. It sits beside the plugins' policies, and beside the default policy's grants when no plugin grants.
19. **`createHost` also takes a plain config object** and runs it through `defineConfig`.

### `system.info`

20. **`system.info` is a built-in operation that needs no permission.** Everyone holds `system.info`, whatever the access policies say, because the login screen is drawn before anyone has signed in. It is the only such permission. Since the decision review (2.11), the list of server plugins is left out for anonymous callers: the login screen needs the logins, and the plugin list only maps the server for an attacker.
21. **It also reports the actor the call runs as** (`id`, `kind`, `name`, `anonymous`), so the Studio can show who is signed in without a second operation. It never includes claims.
22. **`createCore` without a host reports `mode: 'local'`, no logins and no plugins.**

### Studio

23. **`defineStudioPlugin` is a contract only.** Core has no React, so the component type is a parameter. `@vandracms/studio` fills it in and owns `defineStudio`. Inputs are keyed by plugin field type name, which always contains a dot. `@vandracms/studio` loads Studio plugins from the project's `vandra.studio.ts` (M3).

### Added in M2

24. **The host turns a preview token into its actor before asking any auth plugin**, from `Authorization: Bearer vpt_...` or, on a `GET`, the `vandra-preview` query parameter. A token that is wrong or expired is `unauthenticated`. Actor ids starting with `preview:` are refused from auth plugins, like `local:` and `system:`.
25. **`preview` is a config key**: `urls` (a function per type), `origin`, `secret`, `maxAge` and `param`. `defineConfig` checks its shape. `createHost` in hosted mode requires the secret. See `../operations/README.md`, decisions 60 to 64.
26. **`host.resolveActors` is also the answer to the `actors.resolve` operation.**

### Added in M3

27. **Routes that are not logins go in `routes`, under `/plugins/<plugin name>/`** (or `/auth/`), such as `/plugins/graphql` or `/plugins/webhooks/receive`. Namespacing by plugin name means two plugins can never collide and no plugin can shadow the API, MCP or the Studio. The plugin's own root, `/plugins/<name>`, is a valid route. A path ending in `/*` also matches every path below it, and the handler gets that part as `context.rest`. An exact route wins over a wildcard and a longer wildcard over a shorter one. `ServerPlugin.routes` holds every route of the plugin, its `auth.routes` included. `@vandracms/server` passes every path under `/auth/` and `/plugins/` to `host.route`.
28. **`PluginContext.authenticate(request)` gives a route the request's actor**, found exactly as for an operation (preview token, auth plugins in order, then the local or anonymous actor), so a GraphQL route can run operations as the caller. Since the freeze the host also applies the origin rule to routes (decision 32).
29. **`committed` hooks hear about every change after the store has it** (see `../operations/README.md`, decision 67). They are the durable event hook the webhooks plugin is built on.

### Added in M3 for Studio plugins

30. **Views and tools take a bare component or `{ title, component }`** (M3). A view may add `types` to show only on documents of those types, and a tool an `icon`. Keys are lowercase words joined by hyphens, since the Studio puts them in its addresses (`#/tool/<key>`, `#/doc/<id>/view/<key>`), and the default title is the key written as words. `defineStudioPlugin` returns them normalised, always with a title.
31. **`components` carries slot overrides** (M3), keyed by slot name. Core does not know the slot names; the Studio checks them when it loads the config. The project's own overrides win over a plugin's, and a later plugin's over an earlier one's.

### The freeze (M3)

The plugin API was reviewed and frozen at the end of M3. `api.md` in `core`, `server`, `client`, `studio` and `connector-testkit` records the public types each entry point reaches, as `tsc` declares them without comments. `pnpm check` runs `pnpm api`, which fails when one is out of date; `pnpm api:update` rewrites them, so every later change to the API shows in a diff and is a deliberate one.

32. **The host applies the origin rule to every plugin route.** A request that changes something (any method but `GET`, `HEAD` and `OPTIONS`), carries a cookie and has no `Authorization` header must come from the server's own origin or one in `origins`, as for operations, or `host.route` rejects it with `forbidden` before the route runs. A request without a cookie, such as a webhook from another server or an OIDC callback, is not affected, except on a local server: there nobody needs a cookie to act as the local admin, so a request that changes something and carries an `Origin` must come from an allowed origin whether or not it has a cookie or an `Authorization` header, as the server requires for operations. A request with no `Origin`, which browsers always send on these methods, still passes there. `checkCookieOrigin` is exported for other surfaces.
33. **Hooks get `core` and `waitUntil`.** `call.core` is the core instance, so a hook can read and write without being handed the store; its calls take an explicit actor such as `pluginActor(name)`. `call.waitUntil(promise)` keeps work going after the response: the server passes the platform's own `waitUntil` (`createHandler(config, { waitUntil })`, or per request as `handler(request, { waitUntil })` on Cloudflare), and without one the promise simply runs on. A rejection goes to `onHookError`. Routes get the same as `context.waitUntil`.
34. **`setup(context)` runs once the host is built**, with `core`, `mode` and every plugin. It is for checks that need the whole config, such as `@vandracms/access-roles` checking that every plugin permission a role names is used by a registered operation. It throws to refuse startup and must not return a promise, since startup does not wait.
35. **An access policy may say which roles an actor has** (`roles(actor)`). `system.permissions` reports what the policies say, and the claims (`actorRoles`) only when no policy answers, so roles a role plugin assigns by id show up.
36. **`isPreviewActor(actor)`** tells a preview link from an anonymous request. `claims.preview` is the document id and `claims.issuer` the issuer's id. A preview actor still never carries the issuer's rights.
37. **`CORE_OPERATIONS` lists every built-in operation by name**, with no code attached, and a type check keeps it equal to the operations core registers. The client builds its namespaces from it and the Studio's `api` offers every one of them, plus `call(name, input)` for plugin operations, so a new built-in operation is added in core alone.
38. **Studio hints that name a field the type does not have throw** when the schema is defined, as every other schema mistake does.
39. **`PluginContext.authenticate` stays required.** `testPluginContext()` in `@vandracms/connector-testkit` builds a context for a route under test.

### After the freeze

40. **`commands` adds lines to the Studio's command palette.** The API changed on purpose for it, after the freeze. Each is `{ title?, run(context), scope?, types?, permission?, keywords? }`, keyed like views and tools, with the title defaulting to the key as words and the scope to `global`. `types` is only for `scope: 'document'`. What `run` is given is a second type parameter, `StudioPluginDef<Component, CommandContext>`, which `@vandracms/studio` fills in as it does the component type, so core stays without React or the Studio's types.
