/**
 * AWS Signature Version 4, as S3 and S3-compatible services (R2, MinIO and
 * others) take it: signed headers for requests this store sends, and signed
 * query strings (presigned URLs) for requests a browser sends.
 *
 * Written here rather than taken from the AWS SDK, which is large, so the
 * package has no dependency beyond core. Checked against the worked examples
 * in the S3 documentation (`test/sigv4.test.ts`).
 */
import { createHash, createHmac } from 'node:crypto'

export interface Credentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string | undefined
}

export interface SigningScope {
  credentials: Credentials
  region: string
  /** Default `s3`. */
  service?: string
}

/** The payload hash of a request whose body is not hashed. S3 accepts it for signed headers and always for presigned URLs. */
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD'

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

/** RFC 3986 encoding, as SigV4 wants it: everything but `A-Z a-z 0-9 - _ . ~` is escaped. */
export function uriEncode(value: string, keepSlash = false): string {
  let out = ''
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte)
    if (/[A-Za-z0-9\-_.~]/.test(char) || (keepSlash && char === '/')) out += char
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

/** `20130524T000000Z` and `20130524`. */
export function amzDate(date: Date): { stamp: string; day: string } {
  const stamp = date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
  return { stamp, day: stamp.slice(0, 8) }
}

/** The path of a URL as S3 signs it: each segment encoded once. */
function canonicalPath(url: URL): string {
  // URL keeps the path percent-encoded; decode it and encode it the SigV4 way.
  const decoded = url.pathname
    .split('/')
    .map((segment) => decodeURIComponent(segment))
    .join('/')
  return uriEncode(decoded || '/', true)
}

function canonicalQuery(params: Iterable<[string, string]>): string {
  return [...params]
    .map(([name, value]) => [uriEncode(name), uriEncode(value)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&')
}

function normalizeHeaders(headers: Record<string, string>): [string, string][] {
  return Object.entries(headers)
    .map(
      ([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')] as [string, string],
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

export interface CanonicalParts {
  method: string
  url: URL
  /** Every header that is signed, `host` included. */
  headers: Record<string, string>
  /** The query parameters, without `X-Amz-Signature`. Default: the URL's own. */
  query?: Iterable<[string, string]>
  payloadHash: string
}

export function canonicalRequest(parts: CanonicalParts): { request: string; signedHeaders: string } {
  const headers = normalizeHeaders(parts.headers)
  const signedHeaders = headers.map(([name]) => name).join(';')
  const request = [
    parts.method.toUpperCase(),
    canonicalPath(parts.url),
    canonicalQuery(parts.query ?? parts.url.searchParams),
    headers.map(([name, value]) => `${name}:${value}\n`).join(''),
    signedHeaders,
    parts.payloadHash,
  ].join('\n')
  return { request, signedHeaders }
}

/** The signature of a canonical request, and the credential scope it was made for. */
export function signature(
  scope: SigningScope,
  date: Date,
  request: string,
): { signature: string; credentialScope: string } {
  const { stamp, day } = amzDate(date)
  const service = scope.service ?? 's3'
  const credentialScope = `${day}/${scope.region}/${service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, credentialScope, sha256Hex(request)].join('\n')
  let key = hmac(`AWS4${scope.credentials.secretAccessKey}`, day)
  key = hmac(key, scope.region)
  key = hmac(key, service)
  key = hmac(key, 'aws4_request')
  return { signature: createHmac('sha256', key).update(stringToSign, 'utf8').digest('hex'), credentialScope }
}

export interface SignRequest {
  method: string
  url: URL
  /** Headers to send and sign. `host`, `x-amz-date` and `x-amz-content-sha256` are added. */
  headers?: Record<string, string>
  /** Hex SHA-256 of the body, or `UNSIGNED-PAYLOAD`. Default: the hash of an empty body. */
  payloadHash?: string
  date?: Date
}

/** The headers to send for a request signed in the `Authorization` header. */
export function signHeaders(scope: SigningScope, input: SignRequest): Record<string, string> {
  const date = input.date ?? new Date()
  const payloadHash = input.payloadHash ?? sha256Hex('')
  const headers: Record<string, string> = {
    ...lowerKeys(input.headers ?? {}),
    host: input.url.host,
    'x-amz-date': amzDate(date).stamp,
    'x-amz-content-sha256': payloadHash,
  }
  if (scope.credentials.sessionToken) headers['x-amz-security-token'] = scope.credentials.sessionToken
  const { request, signedHeaders } = canonicalRequest({
    method: input.method,
    url: input.url,
    headers,
    payloadHash,
  })
  const signed = signature(scope, date, request)
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${scope.credentials.accessKeyId}/${signed.credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signed.signature}`
  // fetch sets Host itself from the URL.
  delete headers.host
  return headers
}

export interface PresignRequest {
  method: string
  url: URL
  /** Headers the request must carry, beside `host`. They are signed, so the request fails without them or with other values. */
  headers?: Record<string, string>
  /** Seconds the URL works for, 1 to 604800. */
  expiresIn: number
  date?: Date
}

/** A URL that carries its own signature, for a browser or anyone else without the keys. */
export function presign(scope: SigningScope, input: PresignRequest): URL {
  const date = input.date ?? new Date()
  const { stamp, day } = amzDate(date)
  const service = scope.service ?? 's3'
  const headers = { ...lowerKeys(input.headers ?? {}), host: input.url.host }
  const signedHeaders = Object.keys(headers).sort().join(';')
  const url = new URL(input.url)
  url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256')
  url.searchParams.set(
    'X-Amz-Credential',
    `${scope.credentials.accessKeyId}/${day}/${scope.region}/${service}/aws4_request`,
  )
  url.searchParams.set('X-Amz-Date', stamp)
  url.searchParams.set('X-Amz-Expires', String(Math.floor(input.expiresIn)))
  if (scope.credentials.sessionToken)
    url.searchParams.set('X-Amz-Security-Token', scope.credentials.sessionToken)
  url.searchParams.set('X-Amz-SignedHeaders', signedHeaders)
  const { request } = canonicalRequest({ method: input.method, url, headers, payloadHash: UNSIGNED_PAYLOAD })
  url.searchParams.set('X-Amz-Signature', signature(scope, date, request).signature)
  // URLSearchParams writes a space as `+`, which S3 reads as a plus sign; write it SigV4's way.
  url.search = `?${canonicalQuery(url.searchParams)}`
  return url
}

function lowerKeys(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = value
  return out
}
