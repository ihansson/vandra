import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsAssets } from '@vandracms/assets-fs'
import {
  type Actor,
  ANONYMOUS_ACTOR,
  type Core,
  createCore,
  decodeQuery,
  defineSchema,
  defineType,
  type ErrorCode,
  f,
  isVandraError,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'

export const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } }),
    defineType({
      name: 'post',
      fields: {
        title: f.string().required(),
        slug: f.string().required().unique(),
        publishedAt: f.datetime(),
        tags: f.array(f.string()),
        author: f.reference('person').required(),
        summary: f.string().localized(),
      },
    }),
    defineType({
      name: 'settings',
      singleton: true,
      fields: { siteName: f.string().required(), tagline: f.string().localized() },
    }),
    defineType({
      name: 'homepage',
      singleton: true,
      localized: true,
      fields: { heading: f.string().required() },
    }),
  ],
})
export type Schema = typeof schema

export const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

/** The token the test server maps to `editor`. */
export const EDITOR_TOKEN = 'editor-token'

const STATUS: Record<ErrorCode, number> = {
  validation: 400,
  invalid_query: 400,
  invalid_schema: 500,
  conflict: 409,
  not_found: 404,
  already_exists: 409,
  unauthenticated: 401,
  forbidden: 403,
  unsupported: 501,
  internal: 500,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export interface RecordedRequest {
  method: string
  path: string
  headers: Headers
  body?: unknown
}

/**
 * A stand-in for `@vandracms/server`, following the routes the client uses, so
 * the HTTP client can be tested before the server exists. It is also the
 * reference for what the client expects from the server.
 */
export function testServer(core: Core) {
  const requests: RecordedRequest[] = []
  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    // The server may be mounted below a path, such as /cms.
    const pathname = url.pathname.replace(/^.*?(?=\/v1\/)/, '')
    const body =
      request.method === 'POST'
        ? await request.json()
        : request.method === 'PUT'
          ? new Uint8Array(await request.arrayBuffer())
          : undefined
    requests.push({ method: request.method, path: url.pathname + url.search, headers: request.headers, body })
    const auth = request.headers.get('Authorization')
    const actor = auth === `Bearer ${EDITOR_TOKEN}` ? editor : ANONYMOUS_ACTOR
    try {
      if (request.method === 'GET' && pathname === '/v1/query')
        return json(
          await core.call('documents.query', decodeQuery(url.searchParams.get('q') ?? ''), { actor }),
        )
      if (request.method === 'POST' && pathname === '/v1/query')
        return json(await core.call('documents.query', body as never, { actor }))
      const doc = pathname.match(/^\/v1\/documents\/([^/]+)$/)
      if (request.method === 'GET' && doc)
        return json(await core.call('documents.get', { id: decodeURIComponent(doc[1]!) }, { actor }))
      if (request.method === 'PUT' && pathname === '/v1/assets') {
        if (request.headers.get('Vandra-Upload') !== '1')
          return json({ error: { code: 'forbidden', message: 'no upload header' } }, 403)
        const p = url.searchParams
        const input: Record<string, unknown> = { filename: p.get('filename'), body }
        const type = request.headers.get('Content-Type')
        if (type && type !== 'application/octet-stream') input.mimeType = type
        if (p.has('id')) input.id = p.get('id')
        if (p.has('fields')) input.fields = JSON.parse(p.get('fields')!)
        return json(await core.call('assets.upload', input as never, { actor }))
      }
      const op = pathname.match(/^\/v1\/op\/([^/]+)$/)
      if (request.method === 'POST' && op) return json(await core.call(op[1]! as never, body, { actor }))
      return new Response('Not found', { status: 404 })
    } catch (error) {
      if (isVandraError(error)) return json({ error: error.toJSON() }, STATUS[error.code])
      throw error
    }
  }
  return {
    requests,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      handle(new Request(new URL(String(input), 'http://cms.test'), init))) as typeof fetch,
  }
}

/** A fresh asset folder for one test. */
export function makeAssets() {
  const root = mkdtempSync(join(tmpdir(), 'vandra-client-'))
  return fsAssets({
    dir: join(root, 'media'),
    stagingDir: join(root, 'staging'),
    baseUrl: '/media',
    allowSvg: true,
  })
}

export function makeCore(): Core {
  return createCore({
    schema,
    store: memoryStore(),
    assets: makeAssets(),
    now: () => '2026-12-01T00:00:00.000Z',
  })
}
