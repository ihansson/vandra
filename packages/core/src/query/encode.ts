/**
 * The `q` parameter of `GET /v1/query` (spec section 05): the JSON query form
 * with object keys sorted at every depth, base64url encoded without padding,
 * so that identical queries share one cache entry. The client encodes and the
 * server decodes, so both live here.
 */
import { VandraError } from '../errors.js'
import type { Query } from './form.js'

/** The JSON text of a value with object keys sorted at every depth and `undefined` left out. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key]
      if (item !== undefined) out[key] = sortKeys(item)
    }
    return out
  }
  return value
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** Encode a query for `GET /v1/query?q=`. */
export function encodeQuery(query: Query): string {
  return toBase64Url(new TextEncoder().encode(canonicalJson(query)))
}

/**
 * Decode the `q` parameter. Only the encoding is checked here. The query
 * itself is checked against the schema by the query engine, as for `POST`.
 */
export function decodeQuery(param: string): Query {
  let parsed: unknown
  try {
    if (!/^[A-Za-z0-9_-]*$/.test(param)) throw new Error('not base64url')
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(param)))
  } catch {
    throw new VandraError('invalid_query', 'The "q" parameter is not a base64url encoded JSON query.', {
      path: ['q'],
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new VandraError('invalid_query', 'The "q" parameter must encode a JSON object.', { path: ['q'] })
  return parsed as Query
}
