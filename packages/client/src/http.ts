/**
 * The HTTP transport, following the routes of spec sections 02 and 05:
 *
 * - `POST /v1/op/<name>` with the operation's JSON input as the body.
 * - `GET /v1/query?q=<encoded>` for published queries whose encoded form is
 *   at most 2 KB, so identical queries share one cache entry.
 * - `POST /v1/query` with the JSON query form as the body otherwise.
 * - `GET /v1/documents/:id` for `documents.get` in the published perspective.
 * - `PUT /v1/assets` for `assets.upload` with a `body`: the file as the
 *   streamed request body, the other inputs as query parameters.
 *
 * A successful response body is the operation's output as JSON. A failed one
 * is `{ "error": { code, message, path?, details? } }`.
 */
import {
  type ErrorCode,
  type ErrorShape,
  encodeQuery,
  type Query,
  type QueryResponse,
  VandraError,
} from '@vandracms/core'
import type { Transport } from './transport.js'

/** The longest `q` parameter sent with `GET`. Longer queries are sent with `POST`. */
export const GET_QUERY_LIMIT = 2048

/** Sent with every `PUT /v1/assets`, so that a cookie-authenticated upload cannot come from a plain form. */
export const UPLOAD_HEADER = 'Vandra-Upload'

type Awaitable<T> = T | Promise<T>

export interface HttpTransportOptions {
  /** Where the server is mounted, such as `https://cms.example.com` or `/cms`. The routes start with `/v1` below it. */
  url: string
  /** A bearer token, sent as `Authorization: Bearer <token>`. A function is asked before every request. */
  token?: string | (() => Awaitable<string | undefined>)
  /** Extra headers for every request. A function is asked before every request. */
  headers?: HeadersInit | (() => Awaitable<HeadersInit>)
  /** Passed to `fetch`. Use `include` to send a session cookie to another origin. */
  credentials?: RequestCredentials
  /** The `fetch` to use. Defaults to the global one. */
  fetch?: typeof fetch
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: 'validation',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  501: 'unsupported',
}

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'validation',
  'invalid_schema',
  'invalid_query',
  'conflict',
  'not_found',
  'already_exists',
  'unauthenticated',
  'forbidden',
  'unsupported',
  'internal',
])

function isErrorShape(value: unknown): value is ErrorShape {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ErrorShape).code === 'string' &&
    ERROR_CODES.has((value as ErrorShape).code) &&
    typeof (value as ErrorShape).message === 'string'
  )
}

/** Turn a failed response into the structured error every surface uses. */
async function toError(response: Response, route: string): Promise<VandraError> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  const shape = isErrorShape((body as { error?: unknown } | undefined)?.error)
    ? (body as { error: ErrorShape }).error
    : isErrorShape(body)
      ? body
      : undefined
  if (shape) {
    const extra: { path?: ErrorShape['path']; details?: Record<string, unknown> } = {}
    if (shape.path) extra.path = shape.path
    extra.details = { ...shape.details, status: response.status }
    return new VandraError(shape.code, shape.message, extra)
  }
  return new VandraError(
    STATUS_CODES[response.status] ?? 'internal',
    `${route} answered ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`,
    { details: { status: response.status } },
  )
}

export function httpTransport(options: HttpTransportOptions): Transport {
  const base = options.url.replace(/\/+$/, '')
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))

  async function headers(contentType: string | undefined): Promise<Headers> {
    const out = new Headers(typeof options.headers === 'function' ? await options.headers() : options.headers)
    out.set('Accept', 'application/json')
    if (contentType) out.set('Content-Type', contentType)
    const token = typeof options.token === 'function' ? await options.token() : options.token
    if (token) out.set('Authorization', `Bearer ${token}`)
    return out
  }

  async function request(
    method: 'GET' | 'POST' | 'PUT',
    route: string,
    body?: unknown,
    raw?: { body: BodyInit; contentType: string; headers: Record<string, string> },
  ): Promise<unknown> {
    const init: RequestInit & { duplex?: 'half' } = {
      method,
      headers: await headers(raw ? raw.contentType : body !== undefined ? 'application/json' : undefined),
    }
    if (raw) {
      for (const [name, value] of Object.entries(raw.headers)) (init.headers as Headers).set(name, value)
      init.body = raw.body
      // A streamed request body needs this in fetch.
      if (raw.body instanceof ReadableStream) init.duplex = 'half'
    } else if (body !== undefined) init.body = JSON.stringify(body)
    if (options.credentials) init.credentials = options.credentials
    const response = await doFetch(`${base}${route}`, init)
    if (!response.ok) throw await toError(response, `${method} ${route.split('?')[0]}`)
    return response.json()
  }

  async function query(form: Query): Promise<QueryResponse> {
    // Only the published perspective is cacheable (spec section 05).
    if ((form.perspective ?? 'published') === 'published') {
      const q = encodeQuery(form)
      if (q.length <= GET_QUERY_LIMIT) return (await request('GET', `/v1/query?q=${q}`)) as QueryResponse
    }
    return (await request('POST', '/v1/query', form)) as QueryResponse
  }

  return {
    query,
    async call(name, input) {
      if (name === 'documents.query') return query(input as Query)
      if (name === 'documents.get') {
        const { id, perspective, ...rest } = (input ?? {}) as { id?: unknown; perspective?: unknown }
        if (
          typeof id === 'string' &&
          id.length > 0 &&
          (perspective ?? 'published') === 'published' &&
          Object.keys(rest).length === 0
        )
          return request('GET', `/v1/documents/${encodeURIComponent(id)}`)
      }
      if (name === 'assets.upload') {
        const { body, filename, mimeType, id, fields, ...rest } = (input ?? {}) as Record<string, unknown>
        if (body !== undefined && Object.keys(rest).length === 0) {
          const params = new URLSearchParams()
          if (typeof filename === 'string') params.set('filename', filename)
          if (typeof mimeType === 'string') params.set('mimeType', mimeType)
          if (typeof id === 'string') params.set('id', id)
          if (fields !== undefined) params.set('fields', JSON.stringify(fields))
          return request('PUT', `/v1/assets?${params}`, undefined, {
            body: body as BodyInit,
            contentType: typeof mimeType === 'string' ? mimeType : 'application/octet-stream',
            // A custom header a plain HTML form cannot send, for the cookie request rules.
            headers: { [UPLOAD_HEADER]: '1' },
          })
        }
      }
      return request('POST', `/v1/op/${name}`, input ?? {})
    },
  }
}
