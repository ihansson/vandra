/**
 * A fake GitHub: the OAuth authorize and token endpoints and the few API
 * routes the plugin calls, answering as GitHub documents them. It checks
 * what a real provider checks: client credentials, one-time codes bound to
 * the redirect URI, and PKCE S256.
 */

export interface FakeUser {
  id: number
  login: string
  name?: string
  avatarUrl?: string
  orgs?: string[]
  teams?: string[]
  /** `owner/name` → permission. */
  repos?: Record<string, 'pull' | 'push' | 'admin'>
}

const encoder = new TextEncoder()

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)))
  let binary = ''
  for (const byte of digest) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function fakeGithub(options: { clientId: string; clientSecret: string }) {
  const users = new Map<number, FakeUser>()
  const codes = new Map<string, { user: number; redirectUri: string; challenge?: string; scope: string }>()
  const tokens = new Map<string, { user: number; scope: string }>()
  const calls: string[] = []
  let counter = 0

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  function bearerUser(request: Request): FakeUser | undefined {
    const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
    const held = token ? tokens.get(token) : undefined
    return held ? users.get(held.user) : undefined
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    calls.push(`${request.method} ${url.host}${url.pathname}`)

    if (
      url.host === 'github.test' &&
      url.pathname === '/login/oauth/access_token' &&
      request.method === 'POST'
    ) {
      const form = new URLSearchParams(await request.text())
      if (form.get('client_id') !== options.clientId || form.get('client_secret') !== options.clientSecret)
        return json(200, { error: 'incorrect_client_credentials' })
      const code = codes.get(form.get('code') ?? '')
      codes.delete(form.get('code') ?? '')
      if (!code || code.redirectUri !== form.get('redirect_uri'))
        return json(200, { error: 'bad_verification_code' })
      if (code.challenge !== undefined) {
        const verifier = form.get('code_verifier')
        if (!verifier || (await challengeOf(verifier)) !== code.challenge)
          return json(200, { error: 'bad_verification_code' })
      }
      const token = `gho_fake${++counter}`
      tokens.set(token, { user: code.user, scope: code.scope })
      return json(200, { access_token: token, token_type: 'bearer', scope: code.scope })
    }

    if (url.host !== 'api.github.test') return json(404, { message: 'Not Found' })

    const appToken = /^\/applications\/([^/]+)\/token$/.exec(url.pathname)
    if (appToken && request.method === 'DELETE') {
      if (
        request.headers.get('authorization') !==
        `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`
      )
        return json(401, { message: 'Requires authentication' })
      const { access_token } = (await request.json()) as { access_token: string }
      tokens.delete(access_token)
      return new Response(null, { status: 204 })
    }

    const user = bearerUser(request)
    if (!user) return json(401, { message: 'Bad credentials' })
    const scope = [...tokens.values()].find((t) => t.user === user.id)?.scope ?? ''

    if (url.pathname === '/user')
      return json(200, {
        id: user.id,
        login: user.login,
        name: user.name ?? null,
        avatar_url: user.avatarUrl ?? null,
      })

    const org = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(url.pathname)
    if (org) {
      if (!scope.split(' ').includes('read:org')) return json(403, { message: 'Missing read:org' })
      return user.orgs?.includes(org[1]!)
        ? json(200, { state: 'active', role: 'member' })
        : json(404, { message: 'Not Found' })
    }

    const team = /^\/orgs\/([^/]+)\/teams\/([^/]+)\/memberships\/([^/]+)$/.exec(url.pathname)
    if (team) {
      const member = team[3] === user.login && user.teams?.includes(`${team[1]}/${team[2]}`)
      return member ? json(200, { state: 'active', role: 'member' }) : json(404, { message: 'Not Found' })
    }

    const repo = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (repo) {
      const permission = user.repos?.[`${repo[1]}/${repo[2]}`]
      if (!permission) return json(404, { message: 'Not Found' })
      return json(200, {
        full_name: `${repo[1]}/${repo[2]}`,
        permissions: { pull: true, push: permission !== 'pull', admin: permission === 'admin' },
      })
    }

    return json(404, { message: 'Not Found' })
  }

  return {
    users,
    calls,
    /** Live GitHub tokens. The plugin should leave none behind. */
    tokens,
    add(user: FakeUser) {
      users.set(user.id, user)
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init))) as typeof fetch,
    /**
     * What GitHub's authorize page does when `userId` approves: check the
     * request and send the browser to the callback with a code.
     */
    async approve(authorizeUrl: string, userId: number, opts: { deny?: boolean } = {}): Promise<string> {
      const url = new URL(authorizeUrl)
      if (url.host !== 'github.test' || url.pathname !== '/login/oauth/authorize')
        throw new Error(`Not an authorize URL: ${authorizeUrl}`)
      if (url.searchParams.get('client_id') !== options.clientId) throw new Error('Wrong client id.')
      const redirectUri = url.searchParams.get('redirect_uri')!
      const state = url.searchParams.get('state')!
      const back = new URL(redirectUri)
      back.searchParams.set('state', state)
      if (opts.deny) {
        back.searchParams.set('error', 'access_denied')
        return back.href
      }
      const method = url.searchParams.get('code_challenge_method')
      if (method !== null && method !== 'S256') throw new Error('Only S256 is supported.')
      const code = `code${++counter}`
      const challenge = url.searchParams.get('code_challenge')
      codes.set(code, {
        user: userId,
        redirectUri,
        scope: url.searchParams.get('scope') ?? '',
        ...(challenge ? { challenge } : {}),
      })
      back.searchParams.set('code', code)
      return back.href
    },
  }
}
