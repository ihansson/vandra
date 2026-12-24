import { type Actor, definePlugin, type ServerPlugin, VandraError } from '@vandracms/core'

export interface Person {
  name: string
  /** Read by an access plugin such as `@vandracms/access-roles`. */
  roles?: string[]
}

export interface ProxyAuthOptions {
  /**
   * The secret the proxy adds to every request it forwards, so a request
   * that reached the server without passing the proxy is refused.
   */
  secret: string
  /** Who may sign in, by the email address the proxy reports. */
  people: Record<string, Person>
  /** The header that holds the signed-in person's email. */
  userHeader?: string
  /** The header that holds the secret. */
  secretHeader?: string
}

/** Compare without stopping at the first difference, so timing says nothing about the secret. */
function same(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  let diff = left.length ^ right.length
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ (right[i % right.length] ?? 0)
  return diff === 0
}

/**
 * Sign in through an authenticating proxy, such as oauth2-proxy or
 * Cloudflare Access, that puts the person's email in a header.
 */
export function proxyAuth(options: ProxyAuthOptions): ServerPlugin {
  const userHeader = options.userHeader ?? 'x-forwarded-email'
  const secretHeader = options.secretHeader ?? 'x-proxy-secret'
  if (options.secret.length < 32) throw new TypeError('proxyAuth: the secret needs at least 32 characters.')
  const people = new Map(Object.entries(options.people).map(([email, p]) => [email.toLowerCase(), p]))

  // Ids are namespaced by the plugin, and stored in every document's history.
  const actorOf = (email: string, person: Person): Actor => ({
    id: `proxy:${email}`,
    kind: 'person',
    name: person.name,
    claims: { email, roles: person.roles ?? [] },
  })

  return definePlugin({
    name: 'auth-proxy',
    auth: {
      // The proxy signs people in before they reach this route, so it only sends them on.
      login: { label: 'Sign in with company SSO', start: '/auth/proxy' },
      routes: {
        '/auth/proxy': () => new Response(null, { status: 303, headers: { location: '/studio/' } }),
      },

      authenticate(request) {
        const email = request.headers.get(userHeader)?.trim().toLowerCase()
        // No header: not ours. Let the next auth plugin try.
        if (!email) return null
        // A header that is present but cannot be trusted stops the chain.
        if (!same(request.headers.get(secretHeader) ?? '', options.secret))
          throw new VandraError('unauthenticated', 'This request did not come through the sign-in proxy.')
        const person = people.get(email)
        if (!person) throw new VandraError('unauthenticated', `${email} may not sign in to this Studio.`)
        return actorOf(email, person)
      },

      // Names for the ids in history, including people who have not signed in lately.
      resolveActors(ids) {
        return ids.flatMap((id) => {
          const email = id.startsWith('proxy:') ? id.slice('proxy:'.length) : undefined
          const person = email ? people.get(email) : undefined
          return person ? [{ id, name: person.name }] : []
        })
      },
    },
  })
}
