# @vandracms/access-roles

Named roles for Vandra, with rules per document type and per operation. It is a server plugin with an access policy and nothing else, built only on the public plugin API.

```ts
// vandra.config.ts
import { roles } from '@vandracms/access-roles'
import { githubAuth } from '@vandracms/auth-github'
import { tokenAuth } from '@vandracms/auth-token'

export default defineConfig({
  schema,
  store,
  plugins: [
    githubAuth({ clientId, clientSecret }),
    tokenAuth(),
    roles({
      members: { 'github:1234': 'admin', 'github:5678': 'author' },
      roles: {
        // Authors write only their own posts, read the settings and never see form entries.
        author: { extends: 'author', types: { post: 'own', settings: 'read', formSubmission: false } },
        reviewer: { extends: 'viewer', can: ['documents.readDrafts', 'documents.publish'] },
      },
    }),
  ],
})
```

## Built-in roles

| Role     | Can                                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| `public` | Read published content. The role of anonymous requests                                                      |
| `viewer` | Read published content, the schema, the capabilities and actor names. Not drafts                            |
| `author` | The above, plus read and write drafts, preview and upload assets. Not publish, unpublish, delete or restore |
| `editor` | Every `documents.*` and `assets.*` permission                                                               |
| `admin`  | Everything, plugin permissions such as `authToken.manage` and `system.check` included                       |

A role you define with the name of a built-in one replaces it. `extends: 'author'` inside your own `author` starts from the built-in one.

## Where an actor's roles come from

- `claims.roles` (a list) and `claims.role` (one name), which auth plugins set. Names this config does not define are ignored, so an identity provider may send groups of its own.
- `members`, by actor id: `{ 'github:1234': 'admin' }`.
- `assign(actor)`, a function of yours. A name it returns that is not defined is an error.
- `signedIn`, roles every signed-in actor carries. Defaults to none, so a signed-in actor with no role holds nothing.
- An anonymous request has the `anonymous` roles (default `public`). On a private site (`publicRead: false`) core refuses it anyway.
- The local user of a local server has the `local` roles (default `admin`).
- Core's own writes and a plugin's own actor (`system`, `system:<plugin>`) are not limited. A preview link reads the draft core issued it for and published content as an anonymous request could, and writes nothing.

An actor with several roles may do what any one of them allows. A write is allowed only when one role both holds the operation's permission and allows it on the type, so two roles never add up to more than either.

## A role

```ts
{
  extends: 'viewer',                       // or a list
  can: ['documents.readDrafts', 'seo.*'],  // names, "prefix.*" or "*"
  cannot: ['documents.delete'],            // removes what it extends; its own can wins
  types: {
    post: 'own',
    settings: 'read',
    formSubmission: false,
    page: { read: true, write: 'own', owner: 'author', except: ['documents.unpublish'] },
    '*': 'published',                      // every type not listed
  },
}
```

| Type rule                              | Reads                                     | Writes                                                                            |
| -------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| `false`                                | none                                      | none                                                                              |
| `'read'`                               | all                                       | none                                                                              |
| `'published'`                          | published only                            | none                                                                              |
| `'own'`                                | all                                       | only documents whose owner field holds the actor's id, before and after the write |
| `{ read, write, only, except, owner }` | `true`, `false`, `'published'` or `'own'` | `true`, `false` or `'own'`; `only` and `except` name operations or permissions    |

The owner field is `owner` unless the plugin's `owner` option or the rule says otherwise. It is a top-level string field holding an actor id. `read: 'own'` is a filter core merges into every query, count and lookup before it runs, so pages and counts stay right.

A permission under a core prefix (`documents.`, `assets.`, `actors.`, `schema.`, `system.`) that no operation uses is an error when the config loads, with the nearest name suggested. A plugin's permission, such as `authToken.manage`, is checked the same way when the server starts, once every plugin's operations are registered, so a role that names a plugin missing from the config fails at startup.

`system.permissions` reports the roles this plugin finds for the actor (`members` and `assign` included), not only the claims.

## API tokens

A token from `@vandracms/auth-token` (an agent with a `claims.scope`) keeps its scope. It also carries the roles its creator held when they made it, so every rule here, per type and per owner, holds for the token as it does for them. The scope and the roles both apply, and neither widens the other. Under an `'own'` rule a token owns what names its own id (`token:<id>`), not its creator's. The names are fixed when the token is made: changing what a role may do changes its tokens too, but taking a role from a person does not, so revoke their tokens as well. A token whose roles are no longer in the config can do nothing. A token with no role, such as one from the config or one made before this plugin was added, can do what its scope allows; give it a role by id in `members` to narrow it. A person with a `claims.scope` is held to its roles, and the scope narrows them too, so a claim copied from an identity provider cannot stand in for a role. Only `admin` holds `authToken.manage`, so only admins mint tokens.

`system.permissions` answers from this policy, so the Studio hides what a role cannot do.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md). Where the two differ, the specification is right and this list has a bug.

1. A signed-in actor with no role holds nothing, not even what an anonymous request may do. Otherwise a role that reads only its own documents would sit beside one that reads everything. `signedIn: 'public'` gives everyone the floor.
2. Roles add up per role, not per permission: a write needs one role that holds the permission and allows the type.
3. Type rules only narrow. Permissions are granted by `can`, and `types` decides where they apply.
4. A role's own `types`, `'*'` included, replace the rules of the roles it extends.
5. `only` and `except` apply to writes. Reads are decided by `read`.
6. For a plugin's operation, the permission is checked across all the actor's roles by core, and the type rules of each role then apply to its writes, since the plugin cannot see which permission an unknown operation needs.
7. Permissions under a plugin's prefix (such as `authToken.manage`) are checked for their shape when the config loads and against the registered operations when the server starts, in the plugin's `setup`, so a misspelt one refuses startup.
8. `system.permissions` reports every role this plugin finds for the actor, those from `members` and `assign` as well as those from the claims.
9. Roles from claims that the config does not define are ignored; roles named in the config that are not defined are an error.
10. The local user is `admin` and core's own actors are not limited, so a local server and plugins that write their own documents keep working.
11. A preview link does not carry its issuer's roles, so outside its own draft it reads what an anonymous request may read. Core applies that read rule itself, and this plugin gives a link the two read permissions plus whatever the anonymous roles hold. `isPreviewActor(actor)` from core tells a preview link apart, and `claims.preview` and `claims.issuer` hold the document and the issuer's id.
