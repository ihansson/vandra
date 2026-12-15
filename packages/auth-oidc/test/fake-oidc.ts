/**
 * A fake OpenID Connect provider: discovery, JWKS, the authorize step, the
 * token, userinfo and revocation endpoints, answering as the specs describe.
 * It checks what a real provider checks: client authentication, one-time
 * codes bound to the redirect URI, and PKCE S256. Its ID tokens are really
 * signed, and `tamper` lets a test send a bad one.
 */

export interface FakePerson {
  sub: string
  name?: string
  email?: string
  email_verified?: boolean | string
  picture?: string
  groups?: string[]
  [claim: string]: unknown
}

export interface Tamper {
  /** Changes the ID token's header or claims before signing. */
  header?: (header: Record<string, unknown>) => Record<string, unknown>
  claims?: (claims: Record<string, unknown>) => Record<string, unknown>
  /** Signs with a key the JWKS does not hold, under the same kid. */
  foreignKey?: boolean
  /** Replaces the whole ID token. */
  token?: (signed: string) => string
  /** What userinfo answers. */
  userinfo?: (claims: Record<string, unknown>) => Record<string, unknown>
}

const encoder = new TextEncoder()

function b64url(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes
  let binary = ''
  for (const byte of data) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function challengeOf(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))))
}

interface KeyPair {
  kid: string
  alg: 'RS256' | 'ES256'
  privateKey: CryptoKey
  publicJwk: JsonWebKey
}

async function makeKey(kid: string, alg: 'RS256' | 'ES256' = 'RS256'): Promise<KeyPair> {
  const pair =
    alg === 'RS256'
      ? await crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify'],
        )
      : await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const publicJwk: JsonWebKey =
    alg === 'RS256' ? { kty: 'RSA', n: jwk.n, e: jwk.e } : { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }
  return { kid, alg, privateKey: pair.privateKey, publicJwk }
}

async function sign(key: KeyPair, header: Record<string, unknown>, claims: Record<string, unknown>) {
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`
  const params = key.alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5' } : { name: 'ECDSA', hash: 'SHA-256' }
  const signature = new Uint8Array(await crypto.subtle.sign(params, key.privateKey, encoder.encode(input)))
  return `${input}.${b64url(signature)}`
}

export interface FakeOidcOptions {
  issuer: string
  clientId: string
  /** Leave out for a public client. */
  clientSecret?: string
  /** How the client must authenticate. Defaults to basic, or none without a secret. */
  authMethod?: 'client_secret_basic' | 'client_secret_post' | 'none'
  alg?: 'RS256' | 'ES256'
  userinfo?: boolean
  revocation?: boolean
  issParameter?: boolean
  /** The issuer the discovery document names. Defaults to `issuer`. */
  discoveryIssuer?: string
  now: () => number
}

export async function fakeOidc(options: FakeOidcOptions) {
  const people = new Map<string, FakePerson>()
  const codes = new Map<string, { sub: string; redirectUri: string; challenge?: string; nonce?: string }>()
  const accessTokens = new Map<string, string>()
  const calls: string[] = []
  const authMethod = options.authMethod ?? (options.clientSecret ? 'client_secret_basic' : 'none')
  const alg = options.alg ?? 'RS256'
  let keys = [await makeKey('key-1', alg)]
  const foreign = await makeKey('key-1', alg)
  let counter = 0
  let tamper: Tamper = {}
  const base = new URL(options.issuer)
  const at = (path: string) => `${base.origin}${base.pathname.replace(/\/+$/, '')}${path}`

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  function clientOk(request: Request, form: URLSearchParams): boolean {
    const basic = /^Basic (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
    if (authMethod === 'client_secret_basic') {
      if (!basic || form.has('client_secret')) return false
      const [user, pass] = atob(basic).split(':').map(decodeURIComponent)
      return user === options.clientId && pass === options.clientSecret
    }
    if (basic) return false
    if (form.get('client_id') !== options.clientId) return false
    if (authMethod === 'client_secret_post') return form.get('client_secret') === options.clientSecret
    return !form.has('client_secret')
  }

  async function idToken(sub: string, nonce: string | undefined): Promise<string> {
    const person = people.get(sub)!
    const seconds = Math.floor(options.now() / 1000)
    let claims: Record<string, unknown> = {
      iss: options.issuer,
      sub,
      aud: options.clientId,
      exp: seconds + 300,
      iat: seconds,
      ...(nonce !== undefined ? { nonce } : {}),
      ...(options.userinfo ? { name: person.name } : person),
    }
    claims.sub = sub
    let header: Record<string, unknown> = { alg, typ: 'JWT', kid: keys[0]!.kid }
    if (tamper.header) header = tamper.header(header)
    if (tamper.claims) claims = tamper.claims(claims)
    const signed = await sign(tamper.foreignKey ? foreign : keys[0]!, header, claims)
    return tamper.token ? tamper.token(signed) : signed
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    calls.push(`${request.method} ${url.pathname}`)
    if (url.origin !== base.origin) return json(404, { error: 'not_found' })

    if (url.href === at('/.well-known/openid-configuration'))
      return json(200, {
        issuer: options.discoveryIssuer ?? options.issuer,
        authorization_endpoint: at('/authorize'),
        token_endpoint: at('/token'),
        jwks_uri: at('/jwks'),
        ...(options.userinfo ? { userinfo_endpoint: at('/userinfo') } : {}),
        ...(options.revocation ? { revocation_endpoint: at('/revoke') } : {}),
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: [alg],
        token_endpoint_auth_methods_supported: [authMethod],
        code_challenge_methods_supported: ['S256'],
        ...(options.issParameter ? { authorization_response_iss_parameter_supported: true } : {}),
      })

    if (url.href === at('/jwks'))
      return json(200, {
        keys: keys.map((key) => ({ ...key.publicJwk, kid: key.kid, use: 'sig', alg: key.alg })),
      })

    if (url.href === at('/token') && request.method === 'POST') {
      const form = new URLSearchParams(await request.text())
      if (!clientOk(request, form)) return json(401, { error: 'invalid_client' })
      if (form.get('grant_type') !== 'authorization_code')
        return json(400, { error: 'unsupported_grant_type' })
      const code = codes.get(form.get('code') ?? '')
      codes.delete(form.get('code') ?? '')
      if (!code || code.redirectUri !== form.get('redirect_uri')) return json(400, { error: 'invalid_grant' })
      if (code.challenge !== undefined) {
        const verifier = form.get('code_verifier')
        if (!verifier || (await challengeOf(verifier)) !== code.challenge)
          return json(400, { error: 'invalid_grant' })
      }
      const access = `at_${++counter}`
      accessTokens.set(access, code.sub)
      return json(200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: 300,
        id_token: await idToken(code.sub, code.nonce),
      })
    }

    if (url.href === at('/userinfo')) {
      const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
      const sub = token ? accessTokens.get(token) : undefined
      if (!sub) return json(401, { error: 'invalid_token' })
      const claims = { ...people.get(sub)! }
      return json(200, tamper.userinfo ? tamper.userinfo(claims) : claims)
    }

    if (url.href === at('/revoke') && request.method === 'POST') {
      const form = new URLSearchParams(await request.text())
      if (!clientOk(request, form)) return json(401, { error: 'invalid_client' })
      accessTokens.delete(form.get('token') ?? '')
      return new Response(null, { status: 200 })
    }

    return json(404, { error: 'not_found' })
  }

  return {
    people,
    calls,
    /** Live access tokens. With revocation on, the plugin should leave none behind. */
    accessTokens,
    add(person: FakePerson) {
      people.set(person.sub, person)
    },
    setTamper(next: Tamper) {
      tamper = next
    },
    /** Replaces the signing key, as a provider does when it rotates keys. */
    async rotate() {
      keys = [await makeKey(`key-${++counter}`, alg)]
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(input, init))) as typeof fetch,
    /**
     * What the provider's sign-in page does when `sub` approves: check the
     * request and send the browser to the callback with a code.
     */
    async approve(authorizeUrl: string, sub: string, opts: { error?: string } = {}): Promise<string> {
      const url = new URL(authorizeUrl)
      if (url.href.split('?')[0] !== at('/authorize'))
        throw new Error(`Not an authorize URL: ${authorizeUrl}`)
      if (url.searchParams.get('client_id') !== options.clientId) throw new Error('Wrong client id.')
      if (url.searchParams.get('response_type') !== 'code') throw new Error('Only the code flow.')
      if (!url.searchParams.get('scope')?.split(' ').includes('openid'))
        throw new Error('Not an OpenID request.')
      const redirectUri = url.searchParams.get('redirect_uri')!
      const back = new URL(redirectUri)
      back.searchParams.set('state', url.searchParams.get('state')!)
      if (options.issParameter) back.searchParams.set('iss', options.issuer)
      if (opts.error) {
        back.searchParams.set('error', opts.error)
        return back.href
      }
      const method = url.searchParams.get('code_challenge_method')
      if (method !== null && method !== 'S256') throw new Error('Only S256 is supported.')
      const code = `code${++counter}`
      const challenge = url.searchParams.get('code_challenge')
      const nonce = url.searchParams.get('nonce')
      codes.set(code, {
        sub,
        redirectUri,
        ...(challenge ? { challenge } : {}),
        ...(nonce ? { nonce } : {}),
      })
      back.searchParams.set('code', code)
      return back.href
    },
  }
}
