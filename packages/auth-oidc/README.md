# @vandracms/auth-oidc

Sign in with any OpenID Connect provider for Vandra (spec sections 08 and 10): Okta, Entra ID, Google, Auth0, Keycloak, Authentik, Zitadel and the rest.

```ts
// vandra.config.ts
import { oidcAuth } from '@vandracms/auth-oidc'
export default defineConfig({
  schema,
  store,
  plugins: [
    oidcAuth({
      issuer: 'https://acme.okta.com',
      clientId: process.env.OIDC_CLIENT_ID!,
      clientSecret: process.env.OIDC_CLIENT_SECRET!,
      secret: process.env.VANDRA_SECRET!, // 32+ characters: openssl rand -base64 32
      allow: { domains: ['acme.com'] },
      label: 'Sign in with Okta',
    }),
  ],
})

// schema.ts
import { oidcSchema } from '@vandracms/auth-oidc/schema'
export default defineSchema({ types, plugins: [oidcSchema()] })
```

Register a web application with the provider, with the redirect URI `https://<your server><mount>/auth/oidc/callback`.

| Route                 | Method | What it does                                                              |
| --------------------- | ------ | ------------------------------------------------------------------------- |
| `/auth/oidc/start`    | GET    | Sends the browser to the provider. `?return=` is the page to come back to |
| `/auth/oidc/callback` | GET    | Finishes the sign-in, sets the session cookie, returns to that page       |
| `/auth/oidc/logout`   | POST   | Clears the session cookie. 204                                            |

A failed sign-in comes back with `vandra-login-error=denied|expired|not_allowed|failed` added to the return page's query.

## Who may sign in

`allow` is required. A person passes when any rule matches.

| Rule       | Example                                | Checked against                                                      |
| ---------- | -------------------------------------- | -------------------------------------------------------------------- |
| `subjects` | `['00u1abcd']`                         | The `sub` claim, exactly                                             |
| `emails`   | `['ada@acme.com']`                     | The `email` claim without regard to case, only when `email_verified` |
| `domains`  | `['acme.com']`                         | The domain of a verified email. Subdomains do not match              |
| `groups`   | `['cms-editors']`                      | The `groups` claim, or the claim `groupsClaim` names                 |
| `check`    | `(claims) => claims.hd === 'acme.com'` | Anything else. `() => true` lets in everyone the provider signs in   |

## Roles

`roles` puts role names in `claims.roles` for a role plugin such as `@vandracms/access-roles`:

```ts
roles: { claim: 'groups', map: { 'cms-admins': ['admin'], 'cms-editors': ['editor'] } }
roles: { claim: 'realm_access.roles' }                  // Keycloak, names copied as they are
roles: (claims) => (claims.email === 'ada@acme.com' ? ['admin'] : ['editor'])
```

Without `map`, values are copied as they are. Role names are letters, digits and `_ . : -`, up to 64 characters, and at most 20 are kept.

## Several providers

Give each its own `provider` id, in both halves:

```ts
plugins: [
  oidcAuth({ provider: 'google', issuer: 'https://accounts.google.com', label: 'Sign in with Google', ... }),
  oidcAuth({ provider: 'okta', issuer: 'https://acme.okta.com', label: 'Sign in with Okta', ... }),
]
// schema.ts
plugins: [oidcSchema({ provider: 'google' }), oidcSchema({ provider: 'okta' })]
```

The routes are then `/auth/google/…` and `/auth/okta/…`, and the actors `google:<sub>` and `okta:<sub>`.

## Provider notes

- **Google**: issuer `https://accounts.google.com`. To limit sign-in to a Workspace domain, use `allow: { domains: ['acme.com'] }` or `check: (c) => c.hd === 'acme.com'`. `authorizationParams: { hd: 'acme.com' }` only preselects the account; it does not enforce anything.
- **Entra ID**: issuer `https://login.microsoftonline.com/<tenant id>/v2.0`. Entra does not send `email_verified`, so `emails` and `domains` never match. Use `groups` (with the groups claim turned on in the app registration), `subjects`, or `check` on `tid` and `oid`.
- **Auth0**: the issuer ends with a slash, `https://<tenant>.auth0.com/`. Write it exactly that way.
- **Keycloak**: issuer `https://<host>/realms/<realm>`. Roles are in `realm_access.roles`.

## Signing one person out

`authOidc.signOut` ends every session of one person, by actor id: `{ id: 'oidc:<sub>' }`. It writes the time to their account document, and a session that began at or before it is refused. The server that ran it refuses at once. Other instances keep an answer for up to a minute, so allow that long. The person can sign in again only while `allow` still lets them, so remove them there, or at the provider, first.

It needs the `authOidc.manage` permission, which the default policy gives every signed-in person and never a token. With a named provider the operation and permission take its prefix, such as `authOidcOkta.signOut`. Each request with a session costs one read of the account by id, at most once a minute per person.

## Design decisions

These are the settled decisions that matter inside this package. What Vandra promises to the people who use it is in the [specification](../../spec/README.md), here [section 08](../../spec/08-plugins-and-auth.md). Where the two differ, the specification is right and this list has a bug.

1. **`allow` is required and needs at least one rule.** Under the default access policy everyone who signs in can do everything, and a public provider such as Google signs in anyone in the world. Letting in everyone is spelt out as `check: () => true`.
2. **The provider is found through discovery only**, from `<issuer>/.well-known/openid-configuration`, whose `issuer` must equal the configured one exactly. Its endpoints must be https (http on localhost only). The document is kept for an hour, and a failure is not kept, so the next sign-in asks again.
3. **The flow is the authorization code flow with `state`, `nonce` and PKCE (S256).** The implicit and hybrid flows are not offered. `pkce: false` exists for a provider that rejects PKCE, though providers that do not know it ignore it.
4. **The `state`, nonce, PKCE verifier and return page live in a second signed cookie**, `__Host-vandra_oidc_<provider>`, lasting 10 minutes and cleared on every callback, so a callback cannot be replayed. Its name is signed with it, so it is never accepted as a session.
5. **The ID token is checked as OpenID Connect Core 3.1.3.7 asks**: an asymmetric signature (RS, PS and ES at 256, 384 and 512 bits, and EdDSA) by a key from the provider's JWKS, `iss`, `aud` (and `azp` when present, or when there are several audiences), `exp` and `iat` with 60 seconds of tolerance, `nbf` when present, and the nonce. `none`, the HMAC algorithms, a `crit` header and RSA keys under 2048 bits are refused. The accepted algorithms are the provider's list unless `algorithms` narrows it.
6. **Keys are kept for 10 minutes.** A token signed with a key id not yet seen fetches the keys again, at most once every 30 seconds, which follows a key rotation without letting a stream of made-up key ids hammer the provider.
7. **The userinfo endpoint is read when the provider has one** (`userinfo: false` turns it off), with the access token from the code exchange. Its `sub` must match the ID token's. Its claims fill in what the ID token lacks; where both have a claim, the signed ID token wins. A signed or encrypted userinfo response is not read, and the sign-in fails.
8. **An email counts only when verified**: `email_verified` is `true`, or the string `"true"`, which some providers send. An unverified email is not shown as the person's name either.
9. **The client authenticates with HTTP Basic** (`client_secret_basic`, with each part form-encoded as RFC 6749 asks), unless the provider lists only `client_secret_post`. With no `clientSecret` it is a public client and relies on PKCE.
10. **RFC 9207 is followed**: an `iss` on the callback must be the configured issuer, and must be there when the provider says it sends one. This closes mix-up attacks when several providers are configured.
11. **The provider's tokens are used during the callback only.** Refresh tokens are not asked for (no `offline_access`), and the access token is revoked (RFC 7009) when the provider offers a revocation endpoint. Nothing secret is stored.
12. **The session is core's `sessionCookie`**, `__Host-vandra_session`, shared with the other login plugins so a browser has one session at a time. It holds the provider id, the `sub`, the display name, the verified email, the roles and a fingerprint of the issuer, client id, `allow`, `groupsClaim` and `roles`. It lasts 7 days by default (`sessionMaxAge`), with no sliding renewal. A session from another provider is never read as this one's.
13. **Rules and roles are checked at sign-in only.** Someone removed from a group keeps working until their session ends, unless they are signed out with the `signOut` operation (above), which is the way to remove one person at once. Changing `allow`, `roles`, the issuer or the client id changes the fingerprint and signs everybody out. Rotating `secret` does the same. A `check` or `roles` function is fingerprinted by its source text.
14. **The actor is `<provider>:<sub>`**, kind `person`, with `claims.oidc` holding the provider, issuer, `sub` and verified email, and `claims.roles` when `roles` is set. The provider id defaults to `oidc`, and `system`, `local`, `preview` and `anonymous` are refused because core keeps those actor ids.
15. **One account document per person, `authOidc.account` (or `authOidc<Provider>.account`), with the id `<provider>-<hex of the first 16 bytes of SHA-256 of the sub>`**, because a `sub` may hold characters a document id cannot. It holds the `sub`, name, verified email and picture so history can show them without calling the provider. It is written through core operations as `system:auth-oidc` only when the profile changed, and is hidden from every other actor. A failed write does not stop the sign-in.
16. **`return` is honoured when it is a path on this server or a URL on the same origin**, as in `@vandracms/auth-github`. The default is the Studio at `<mount>/studio`, or `redirect`.
17. **The callback URL is worked out from the request**, next to the start route and on the same origin. Behind a proxy that changes the host or the protocol, set `callbackUrl`.
18. **Sign-out is POST only, refuses another origin, and is local.** It ends the Vandra session but not the one at the provider. RP-initiated logout (`end_session_endpoint`) is not offered in this version, since it needs the ID token kept around.
19. **Every call to the provider has a 10 second timeout, refuses redirects and reads at most 1 MB**, and any failure fails the sign-in closed.
20. **`authorizationParams` adds parameters such as `prompt`, `login_hint`, `hd` or Auth0's `audience`**, but cannot set the ones the flow owns: `client_id`, `redirect_uri`, `response_type`, `response_mode`, `scope`, `state`, `nonce`, `code_challenge`, `code_challenge_method`, `request` and `request_uri`.

## Testing

The tests run the whole flow through `@vandracms/server` against a fake provider (`test/fake-oidc.ts`) that serves discovery and a JWKS, signs real ID tokens with RS256 or ES256, and checks client authentication, one-time codes bound to the redirect URI and the PKCE verifier. A table of tampered tokens checks each ID token rule. A check against a real provider is still to be done by hand.
