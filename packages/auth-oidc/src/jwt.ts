/**
 * Just enough JOSE to check an ID token: compact JWS with an asymmetric
 * signature, verified with WebCrypto against a key from the provider's JWKS.
 * `none` and the HMAC algorithms are never accepted.
 */

export const SUPPORTED_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
] as const

export type Algorithm = (typeof SUPPORTED_ALGORITHMS)[number]

export interface Jwk {
  kty?: unknown
  kid?: unknown
  use?: unknown
  alg?: unknown
  key_ops?: unknown
  n?: unknown
  e?: unknown
  crv?: unknown
  x?: unknown
  y?: unknown
}

export interface DecodedJwt {
  header: { alg?: unknown; kid?: unknown; typ?: unknown; crit?: unknown }
  payload: Record<string, unknown>
  signingInput: Uint8Array<ArrayBuffer>
  signature: Uint8Array<ArrayBuffer>
}

const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()
const B64URL = /^[A-Za-z0-9_-]*$/

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!B64URL.test(text) || text.length % 4 === 1) throw new Error('not base64url')
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

function jsonPart(text: string): Record<string, unknown> {
  const value = JSON.parse(decoder.decode(fromBase64Url(text))) as unknown
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object')
  return value as Record<string, unknown>
}

/** Splits a compact JWS. Throws on anything malformed. */
export function decodeJwt(token: string): DecodedJwt {
  if (typeof token !== 'string' || token.length > 16_384) throw new Error('token too large')
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('not a compact JWS')
  const [header, payload, signature] = parts as [string, string, string]
  return {
    header: jsonPart(header),
    payload: jsonPart(payload),
    signingInput: encoder.encode(`${header}.${payload}`),
    signature: fromBase64Url(signature),
  }
}

type Params =
  | { import: RsaHashedImportParams; verify: AlgorithmIdentifier | RsaPssParams }
  | { import: EcKeyImportParams; verify: EcdsaParams }
  | { import: { name: 'Ed25519' }; verify: { name: 'Ed25519' } }

function paramsFor(alg: Algorithm): { kty: string; crv?: string; params: Params } {
  const bits = alg.slice(2)
  const hash = `SHA-${bits}`
  switch (alg.slice(0, 2)) {
    case 'RS':
      return {
        kty: 'RSA',
        params: { import: { name: 'RSASSA-PKCS1-v1_5', hash }, verify: { name: 'RSASSA-PKCS1-v1_5' } },
      }
    case 'PS':
      return {
        kty: 'RSA',
        params: {
          import: { name: 'RSA-PSS', hash },
          verify: { name: 'RSA-PSS', saltLength: Number(bits) / 8 },
        },
      }
    case 'ES': {
      const crv = bits === '512' ? 'P-521' : `P-${bits}`
      return {
        kty: 'EC',
        crv,
        params: { import: { name: 'ECDSA', namedCurve: crv }, verify: { name: 'ECDSA', hash } },
      }
    }
    default:
      return {
        kty: 'OKP',
        crv: 'Ed25519',
        params: { import: { name: 'Ed25519' }, verify: { name: 'Ed25519' } },
      }
  }
}

const str = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** The keys in a JWKS that could have made a signature with `alg` and `kid`. */
export function candidateKeys(keys: readonly Jwk[], alg: Algorithm, kid: string | undefined): Jwk[] {
  const { kty, crv } = paramsFor(alg)
  return keys.filter(
    (key) =>
      key.kty === kty &&
      (crv === undefined || key.crv === crv) &&
      (key.use === undefined || key.use === 'sig') &&
      (key.alg === undefined || key.alg === alg) &&
      (!Array.isArray(key.key_ops) || key.key_ops.includes('verify')) &&
      (kid === undefined || key.kid === kid),
  )
}

/** Checks a signature with one JWK. Never throws: a key that does not import does not verify. */
export async function verifySignature(jwt: DecodedJwt, alg: Algorithm, key: Jwk): Promise<boolean> {
  const { kty, crv, params } = paramsFor(alg)
  // Only the public parts, so a stray `d` or a conflicting `alg` cannot change what is imported.
  let jwk: JsonWebKey
  if (kty === 'RSA') {
    if (!str(key.n) || !str(key.e)) return false
    // Keys under 2048 bits are refused.
    if (fromBase64UrlSafe(key.n).length < 256) return false
    jwk = { kty, n: key.n, e: key.e }
  } else if (kty === 'EC') {
    if (!str(key.x) || !str(key.y)) return false
    jwk = { kty, crv: crv!, x: key.x, y: key.y }
  } else {
    if (!str(key.x)) return false
    jwk = { kty, crv: crv!, x: key.x }
  }
  try {
    const cryptoKey = await crypto.subtle.importKey('jwk', jwk, params.import, false, ['verify'])
    return await crypto.subtle.verify(params.verify, cryptoKey, jwt.signature, jwt.signingInput)
  } catch {
    return false
  }
}

function fromBase64UrlSafe(text: string): Uint8Array<ArrayBuffer> {
  try {
    return fromBase64Url(text)
  } catch {
    return new Uint8Array()
  }
}
