# The plugin host and the config

Spec section 08 and the configuration part of section 02. A plugin extends Vandra in up to three places, each with its own entry point. The halves of one plugin share a `name`.

| Half   | Made with            | Wired in                    | Holds                                                             |
| ------ | -------------------- | --------------------------- | ----------------------------------------------------------------- |
| Schema | `defineSchemaPlugin` | `defineSchema({ plugins })` | Document types. Field types are plain `defineFieldType` functions |
| Server | `definePlugin`       | `defineConfig({ plugins })` | `auth`, `access`, `hooks`, `operations`                           |
| Studio | `defineStudioPlugin` | `vandra.studio.ts`          | `inputs`, `views`, `tools`                                        |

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

## Choices made where the spec was silent

These are open to change.

### Plugins

1. **The halves of a plugin are matched by `name`.** That is how the host finds the schema half a server half needs, and why the two may share a prefix.
2. **A server half says it needs its schema half with `schema: { import }`**, where `import` is the line to add to `schema.ts`. The spec asks for an error that names the import, and only the plugin author knows it.
3. **A plugin name is lowercase words joined by hyphens**, such as `auth-github`. A prefix is letters and digits starting with a lowercase letter, as in the schema half.
4. **A prefix is only required once a plugin has operations.** A login provider with no operations and no types reserves nothing.
5. **`hooks` is one hooks object or a list of them.** Each takes the plugin's name unless it has its own.
6. **Falsy entries in `plugins` are skipped**, so a plugin can be switched by environment with `condition && plugin()`.
7. **A plugin gets a `PluginContext` with the core instance and the mode.** For its own writes, such as storing an account, it calls operations as `pluginActor(name)`, whose id is `system:<name>`. Under the default policy that actor may do everything.

### Auth

8. **Plugin routes must be under `/auth/`**, and match the path exactly, for every HTTP method. They can then never shadow the API, MCP or the Studio. Only `auth` has routes. Paths are relative to where the server is mounted, and the server passes the remaining path to `host.route`.
9. **A login's `start` must be one of the plugin's own routes.**
10. **`authenticate` returns `null` to pass and throws `unauthenticated` to refuse.** A refusal stops the chain, so a wrong token is never retried as another provider's credential and never falls back to anonymous.
11. **The host's mode is an option of `createHost`, not part of the config**, because one config file commonly runs local on a laptop and hosted in production. It defaults to `hosted`, the strict one. A third mode, `in-process`, was added after the decision review (1.5) for `createClient({ config })`: it needs no auth plugin, every request is anonymous, and `@vandra/server` and `@vandra/mcp` refuse it, since nothing should serve requests from a host meant for code that passes its own actor.
12. **In local mode a request no auth plugin recognises runs as the local actor**, also when auth plugins are configured. Its id is `local` or starts with `local:`. Core cannot read git config, so the CLI passes the name in `localActor`.
13. **`auth: 'none'` on a hosted server means every request is anonymous.** Under the default policy that is a read-only server for published content. It does not make the server writable by anyone. Setting it together with an auth plugin is an error.
14. **The ids `anonymous`, `system`, `system:*`, `local` and `local:*` are refused from auth plugins**, so a provider cannot hand out an actor that core or another plugin trusts.
15. **`resolveActors` returns a list of `ActorProfile`.** Each auth plugin is asked, in order, for the ids still unknown. A plugin that throws is reported to `onPluginError` and skipped, because a provider being down must not break history. The host answers for the local actor and for `system:<plugin>` itself.
16. **The signed session cookie helper is not here yet.** It belongs with the hosted server in M2, along with the cookie request rules.

### Config

17. **The config carries three switches besides the stores and plugins**: `auth: 'none'`, `publicRead` (default `true`) and `origins` (default none). The spec names all three in sections 08 and 10. `origins` is only checked for shape here. Enforcing it is the server's job.
18. **`publicRead: false` is enforced as an access policy** that grants nothing to the anonymous actor. It sits beside the plugins' policies, and beside the default policy's grants when no plugin grants.
19. **`createHost` also takes a plain config object** and runs it through `defineConfig`.

### `system.info`

20. **`system.info` is a built-in operation that needs no permission.** Everyone holds `system.info`, whatever the access policies say, because the login screen is drawn before anyone has signed in. It is the only such permission. Since the decision review (2.11), the list of server plugins is left out for anonymous callers: the login screen needs the logins, and the plugin list only maps the server for an attacker.
21. **It also reports the actor the call runs as** (`id`, `kind`, `name`, `anonymous`), so the Studio can show who is signed in without a second operation. It never includes claims.
22. **`createCore` without a host reports `mode: 'local'`, no logins and no plugins.**

### Studio

23. **`defineStudioPlugin` is a contract only.** Core has no React, so the component type is a parameter. `@vandra/studio` fills it in and owns `defineStudio`. Inputs are keyed by plugin field type name, which always contains a dot. Studio plugins are not loaded by anything until M4.
