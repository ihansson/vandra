/**
 * The token format and its hash. A token is `vat_<id>_<secret>`: the id names
 * the token document, so a request costs one lookup by id, and the secret is
 * 32 random bytes in base64url. Only a SHA-256 hash of the whole token is
 * kept. A slow password hash is not needed for 256 random bits.
 *
 * Only Web Crypto is used, so this runs on Node, Deno, Bun and Workers.
 */

export const TOKEN_PREFIX = 'vat_'
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
/** Ids hold no `_`, so the first `_` after the prefix ends the id. */
export const TOKEN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const TOKEN_PATTERN = /^vat_([a-z0-9][a-z0-9-]{0,63})_([A-Za-z0-9_-]{43})$/

const encoder = new TextEncoder()

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** A new token id, such as `tok-4f8k2m9q1x7z3c5v`. */
export function newTokenId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let id = 'tok-'
  for (const byte of bytes) id += ID_ALPHABET[byte % 32]
  return id
}

/** A new token for the id. Show it once and keep only its hash. */
export function newToken(id: string): string {
  if (!TOKEN_ID_PATTERN.test(id))
    throw new Error(`"${id}" is not a token id. Use lowercase letters, digits and "-".`)
  return `${TOKEN_PREFIX}${id}_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`
}

/** The id inside a token, or `undefined` when the value is not shaped like one. */
export function parseToken(token: string): string | undefined {
  return TOKEN_PATTERN.exec(token)?.[1]
}

/** `sha256:` and the hex SHA-256 of the token. This is what a token document and the `tokens` option hold. */
export async function hashToken(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token)))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return `sha256:${hex}`
}

/** Compares two strings in time that depends on their length only. */
export function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let at = 0; at < a.length; at++) diff |= a.charCodeAt(at) ^ b.charCodeAt(at)
  return diff === 0
}
