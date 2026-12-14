/**
 * Signed values: a JSON body and an HMAC-SHA256 signature over it, as
 * `<base64url body>.<base64url signature>`. Used for session cookies and
 * preview tokens. The body is readable by whoever holds the value. Only Web
 * Crypto is used, so this runs on Node, Deno, Bun and Workers.
 */
import { VandraError } from '../errors.js'

export const MIN_SECRET_LENGTH = 32

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = new Uint8Array(binary.length)
    for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
    return bytes
  } catch {
    return null
  }
}

export interface Signer {
  /**
   * Sign a JSON body. `purpose` is signed with it, so a value made for one
   * purpose is never accepted for another.
   */
  sign(purpose: string, body: unknown): Promise<string>
  /** The body of a value signed for `purpose` with any of the secrets, or `undefined`. Never throws. */
  verify(purpose: string, value: string): Promise<unknown>
}

/**
 * A signer over one secret or a list of them. A list rotates the secret: the
 * first entry signs and every entry is accepted. `what` names the option in
 * the error for a missing or short secret.
 */
export function createSigner(secret: string | readonly string[] | undefined, what: string): Signer {
  const secrets = typeof secret === 'string' ? [secret] : [...(secret ?? [])]
  if (secrets.length === 0)
    throw new VandraError('invalid_schema', `${what} is required. Read it from the environment.`)
  for (const one of secrets)
    if (typeof one !== 'string' || one.length < MIN_SECRET_LENGTH)
      throw new VandraError(
        'invalid_schema',
        `${what} must be at least ${MIN_SECRET_LENGTH} characters. Make one with \`openssl rand -base64 32\` and keep it in the environment.`,
      )
  // Imported on first use, so making a signer stays synchronous and cannot reject unhandled.
  let keys: Array<Promise<CryptoKey>> | undefined
  const imported = () => {
    keys ??= secrets.map((one) =>
      crypto.subtle.importKey('raw', encoder.encode(one), { name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
        'verify',
      ]),
    )
    return keys
  }
  const signed = (purpose: string, payload: string) => encoder.encode(`${purpose}.${payload}`)

  return {
    async sign(purpose, body) {
      const json = JSON.stringify(body)
      if (json === undefined) throw new VandraError('internal', 'Only JSON can be signed.')
      const payload = toBase64Url(encoder.encode(json))
      const signature = await crypto.subtle.sign('HMAC', await imported()[0]!, signed(purpose, payload))
      return `${payload}.${toBase64Url(new Uint8Array(signature))}`
    },
    async verify(purpose, value) {
      if (typeof value !== 'string') return undefined
      const dot = value.indexOf('.')
      if (dot === -1) return undefined
      const payload = value.slice(0, dot)
      const signature = fromBase64Url(value.slice(dot + 1))
      if (!signature) return undefined
      let ok = false
      for (const key of imported())
        if (await crypto.subtle.verify('HMAC', await key, signature, signed(purpose, payload))) {
          ok = true
          break
        }
      if (!ok) return undefined
      const bytes = fromBase64Url(payload)
      if (!bytes) return undefined
      try {
        return JSON.parse(decoder.decode(bytes))
      } catch {
        return undefined
      }
    },
  }
}
