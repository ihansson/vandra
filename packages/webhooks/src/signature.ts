/**
 * Webhook signatures in the Standard Webhooks form (standardwebhooks.com),
 * so any of its verifier libraries can check a Vandra webhook.
 *
 * A request carries three headers:
 *
 * - `webhook-id`: the delivery's id, the same on every retry, for idempotency.
 * - `webhook-timestamp`: when this attempt was signed, in whole seconds.
 * - `webhook-signature`: `v1,<base64 HMAC-SHA256>` over `<id>.<timestamp>.<body>`.
 *   Several signatures, separated by spaces, while a secret is being rotated.
 *
 * This module imports nothing from Vandra, so a receiving site can use it
 * alone: `import { verifyWebhook } from '@vandracms/webhooks/verify'`. Only Web
 * Crypto is used, so it runs on Node, Deno, Bun and Workers.
 */

export const SECRET_PREFIX = 'whsec_'
/** The shortest plain secret accepted, in characters. A `whsec_` secret needs at least 24 bytes. */
export const MIN_SECRET_LENGTH = 32
/** How far a timestamp may be from the receiver's clock, in seconds, by default. */
export const DEFAULT_TOLERANCE = 300

export const HEADER_ID = 'webhook-id'
export const HEADER_TIMESTAMP = 'webhook-timestamp'
export const HEADER_SIGNATURE = 'webhook-signature'

const encoder = new TextEncoder()

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined
  try {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
    return bytes
  } catch {
    return undefined
  }
}

/**
 * The key bytes of a secret. A `whsec_` secret is base64 after the prefix,
 * as Standard Webhooks writes it. Any other string is used as its UTF-8
 * bytes, and must be at least 32 characters.
 */
export function secretBytes(secret: string): Uint8Array<ArrayBuffer> {
  if (typeof secret !== 'string') throw new TypeError('A webhook secret must be a string.')
  if (secret.startsWith(SECRET_PREFIX)) {
    const bytes = fromBase64(secret.slice(SECRET_PREFIX.length))
    if (!bytes || bytes.length < 24 || bytes.length > 64)
      throw new TypeError(
        'A "whsec_" webhook secret must be 24 to 64 bytes in base64 after the prefix. Make one with generateSecret().',
      )
    return bytes
  }
  if (secret.length < MIN_SECRET_LENGTH)
    throw new TypeError(
      `A webhook secret must be at least ${MIN_SECRET_LENGTH} characters, or a "whsec_" secret. Make one with generateSecret() or \`openssl rand -base64 32\`.`,
    )
  return encoder.encode(secret)
}

/** A new secret, `whsec_` and 32 random bytes in base64. */
export function generateSecret(): string {
  return SECRET_PREFIX + toBase64(crypto.getRandomValues(new Uint8Array(32)))
}

const keys = new Map<string, Promise<CryptoKey>>()

function keyFor(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const cacheKey = `${usage}:${secret}`
  let key = keys.get(cacheKey)
  if (!key) {
    key = crypto.subtle.importKey('raw', secretBytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      usage,
    ])
    // A handful of configured secrets at most, so the cache stays small.
    if (keys.size < 64) keys.set(cacheKey, key)
  }
  return key
}

function signedContent(id: string, timestamp: number, body: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`${id}.${timestamp}.${body}`)
}

/** One `v1,<base64>` signature for each secret, joined by spaces. */
export async function sign(
  secret: string | readonly string[],
  id: string,
  timestamp: number,
  body: string,
): Promise<string> {
  const secrets = typeof secret === 'string' ? [secret] : secret
  const content = signedContent(id, timestamp, body)
  const signatures: string[] = []
  for (const one of secrets) {
    const mac = await crypto.subtle.sign('HMAC', await keyFor(one, 'sign'), content)
    signatures.push(`v1,${toBase64(new Uint8Array(mac))}`)
  }
  return signatures.join(' ')
}

/** The three headers for a body, signed now. */
export async function signatureHeaders(
  secret: string | readonly string[],
  id: string,
  body: string,
  now: number = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = Math.floor(now / 1000)
  return {
    [HEADER_ID]: id,
    [HEADER_TIMESTAMP]: String(timestamp),
    [HEADER_SIGNATURE]: await sign(secret, id, timestamp, body),
  }
}

export interface VerifyOptions {
  /** One secret, or a list while rotating: a signature from any of them is accepted. */
  secret: string | readonly string[]
  /** The request's headers, as a `Headers` or a plain object. */
  headers: Headers | Record<string, string | string[] | undefined>
  /** The raw body, exactly as received. Parse it only after it verifies. */
  body: string
  /** How far the timestamp may be from now, in seconds. Default 300. */
  tolerance?: number
  /** The clock, in milliseconds, for tests. */
  now?: number
}

export interface VerifiedWebhook {
  id: string
  timestamp: number
  /** The parsed body. */
  payload: unknown
}

export class WebhookVerificationError extends Error {
  override name = 'WebhookVerificationError'
}

function header(headers: VerifyOptions['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  for (const [key, value] of Object.entries(headers))
    if (key.toLowerCase() === name) return Array.isArray(value) ? value[0] : value
  return undefined
}

/**
 * Check a webhook's signature and timestamp, then parse its body. Throws a
 * `WebhookVerificationError` for anything wrong, with one message for every
 * bad signature so a caller learns nothing from it.
 */
export async function verifyWebhook(options: VerifyOptions): Promise<VerifiedWebhook> {
  const id = header(options.headers, HEADER_ID)
  const stamp = header(options.headers, HEADER_TIMESTAMP)
  const given = header(options.headers, HEADER_SIGNATURE)
  if (!id || !stamp || !given) throw new WebhookVerificationError('The webhook headers are missing.')
  if (!/^\d{1,12}$/.test(stamp)) throw new WebhookVerificationError('The webhook timestamp is not valid.')
  const timestamp = Number(stamp)
  const now = Math.floor((options.now ?? Date.now()) / 1000)
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE
  if (Math.abs(now - timestamp) > tolerance)
    throw new WebhookVerificationError('The webhook timestamp is too far from now.')

  const content = signedContent(id, timestamp, options.body)
  const secrets = typeof options.secret === 'string' ? [options.secret] : options.secret
  const candidates = given
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .map((part) => fromBase64(part.slice(3)))
    .filter((bytes): bytes is Uint8Array<ArrayBuffer> => bytes !== undefined)
  let valid = false
  for (const secret of secrets) {
    const key = await keyFor(secret, 'verify')
    // crypto.subtle.verify compares in constant time.
    for (const candidate of candidates)
      if (await crypto.subtle.verify('HMAC', key, candidate, content)) valid = true
  }
  if (!valid) throw new WebhookVerificationError('The webhook signature is not valid.')

  let payload: unknown
  try {
    payload = JSON.parse(options.body)
  } catch {
    throw new WebhookVerificationError('The webhook body is not JSON.')
  }
  return { id, timestamp, payload }
}
