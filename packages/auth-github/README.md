# @vandracms/auth-github

Sign in with GitHub for Vandra (spec sections 08 and 10).

```ts
// vandra.config.ts
import { githubAuth } from '@vandracms/auth-github'
export default defineConfig({
  schema,
  store,
  plugins: [
    githubAuth({
      clientId: process.env.GITHUB_CLIENT_ID!,
      clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      secret: process.env.VANDRA_SECRET!, // 32+ characters: openssl rand -base64 32
      allow: { orgs: ['acme'] },
    }),
  ],
})

// schema.ts
import { githubSchema } from '@vandracms/auth-github/schema'
export default defineSchema({ types, plugins: [githubSchema()] })
```

Register an OAuth app (or a GitHub App) with the callback URL `https://<your server><mount>/auth/github/callback`.

| Route                   | Method | What it does                                                        |
| ----------------------- | ------ | ------------------------------------------------------------------- |
| `/auth/github/start`    | GET    | Sends the browser to GitHub. `?return=` is the page to come back to |
| `/auth/github/callback` | GET    | Finishes the sign-in, sets the session cookie, returns to that page |
| `/auth/github/logout`   | POST   | Clears the session cookie. 204                                      |

A failed sign-in comes back with `vandra-login-error=denied|expired|not_allowed|failed` added to the return page's query.

`allow` decides who may sign in. A person passes when any rule matches:

| Rule         | Example            | Checked with                                                                                                                         |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `users`      | `['ada', 'grace']` | The login, without regard to case                                                                                                    |
| `orgs`       | `['acme']`         | Active membership. Asks for `read:org`                                                                                               |
| `teams`      | `['acme/editors']` | Active team membership. Asks for `read:org`                                                                                          |
| `repository` | `'acme/site'`      | Push, maintain or admin permission. A private repository needs `scope: ['repo']` on an OAuth app, or a GitHub App with metadata read |

The actor is `github:<user id>`, kind `person`, with `claims.github.login`. Under the default access policy that person can do everything, which is why `allow` is required.

## Signing one person out

`authGithub.signOut` ends every session of one person, by actor id: `{ id: 'github:1234' }`. It writes the time to their account document, and a session that began at or before it is refused. The server that ran it refuses at once. Other instances keep an answer for up to a minute, so allow that long. The person can sign in again only while `allow` still lets them, so remove them there, or at the provider, first.

It needs the `authGithub.manage` permission, which the default policy gives every signed-in person and never a token. Each request with a session costs one read of the account by id, at most once a minute per person.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md). Where the two differ, the specification is right and this list has a bug.

1. **`allow` is required and needs at least one rule.** Without it any GitHub account in the world would be an editor under the default policy. There is no "anyone" setting.
2. **The flow uses `state` and PKCE (S256).** GitHub has supported PKCE since July 2025. `pkce: false` is there for a GitHub Enterprise Server that does not.
3. **The `state`, the PKCE verifier and the return page live in a second signed cookie**, `__Host-vandra_oauth_github`, made with core's `sessionCookie` and lasting 10 minutes. Its name is signed with it, so it is never accepted as a session (core decision 16). It is cleared on every callback, so a callback cannot be replayed.
4. **The session is core's `sessionCookie`**, `__Host-vandra_session`, holding the GitHub id, login, display name and a fingerprint of `allow`. It lasts 7 days by default (`sessionMaxAge`), with no sliding renewal.
5. **Membership is checked at sign-in only.** Someone removed from the org keeps working until their session ends, unless they are signed out with `authGithub.signOut` (above), which is the way to remove one person at once. Changing `allow` in the config changes the fingerprint and signs everybody out. Rotating `secret` does the same.
6. **GitHub's access token is used during the callback only and then revoked** (`DELETE /applications/{client_id}/token`). Nothing secret is stored, so a stolen store or export gives no GitHub access.
7. **One account document per person, `authGithub.account`, id `github-<user id>`**, holding the public profile so history can show names and avatars without calling GitHub. It is written through core operations as `system:auth-github` and only when the profile changed, and hidden from every other actor like token documents. A failed write does not stop the sign-in.
8. **`return` is honoured when it is a path on this server or a URL on the same origin**, as the Studio's login popup needs. Anything else, including `//host`, backslashes, control characters and credentials in the URL, falls back to the default. The default is the Studio at `<mount>/studio`, or `redirect`.
9. **The callback URL is worked out from the request**, next to the start route and on the same origin. Behind a proxy that changes the host or the protocol, set `callbackUrl`, which also sets the origin `return` must match.
10. **Sign-out is POST only** and refuses another origin, so a page elsewhere cannot sign an editor out. It answers 204 for the Studio to call with `fetch`.
11. **Every call to GitHub has a 10 second timeout and refuses redirects**, and any failure fails the sign-in closed.
12. **`allow_signup=false`** is sent, so the GitHub page does not offer to create an account.
13. **GitHub Enterprise Server is supported through `github.url` and `github.apiUrl`**, which must be https (localhost excepted).
14. **`allow.users` matches logins.** A GitHub login can be renamed and later taken by someone else, so prefer `orgs`, `teams` or `repository` for anything long-lived. The account documents keep the numeric id.

## Testing

The tests run the whole flow through `@vandracms/server` against a fake GitHub (`test/fake-github.ts`) that checks client credentials, one-time codes bound to the redirect URI, and the PKCE verifier. A check against a real OAuth app is still to be done by hand.
