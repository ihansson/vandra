import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fsAssets } from '@vandracms/assets-fs'
import { type AssetStore, defineConfig, type Host, type SignedUpload } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { createHandler, type McpMount, OPENAPI_PATH } from '../src/index.js'
import { serve } from '../src/node.js'
import { assetsDir, EDITOR_TOKEN, makeConfig, post, schema, testAuth } from './fixtures.js'

const quiet = { onError: () => {} }
const HOSTED = 'https://cms.example.com'
const editorHeaders = { Authorization: `Bearer ${EDITOR_TOKEN}` }

describe('starting hosted', () => {
  it('refuses a hosted server with no auth plugin, naming the fix', () => {
    expect(() => createHandler(makeConfig(), { mode: 'hosted', ...quiet })).toThrow(
      /needs at least one auth plugin.*auth: "none"/,
    )
  })

  it('starts with auth: "none", every request anonymous', async () => {
    const handler = createHandler(defineConfig({ schema, store: memoryStore(), auth: 'none' }), {
      mode: 'hosted',
      ...quiet,
    })
    const info = await (await handler(post(`${HOSTED}/v1/op/system.info`, {}))).json()
    expect(info).toMatchObject({ mode: 'hosted', actor: { id: 'anonymous' } })
    await handler.close()
  })

  it('serve refuses a hosted config without auth before binding anything', async () => {
    await expect(serve(makeConfig(), { mode: 'hosted', hostname: '0.0.0.0', port: 0 })).rejects.toThrow(
      /auth plugin/,
    )
  })

  it('serve binds a hosted server beyond localhost and answers any Host', async () => {
    const server = await serve(makeConfig({ auth: true }), {
      mode: 'hosted',
      hostname: '0.0.0.0',
      port: 0,
      ...quiet,
    })
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/v1/op/system.info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...editorHeaders },
        body: '{}',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ mode: 'hosted', actor: { id: 'test:editor' } })
    } finally {
      await server.close()
    }
  })

  it('serve still refuses a local server on every interface', async () => {
    await expect(serve(makeConfig(), { hostname: '0.0.0.0', port: 0 })).rejects.toThrow(
      /only binds to localhost/,
    )
  })

  it('reads requests as addressed to publicUrl, so the same-site Studio passes the Origin rule', async () => {
    const config = makeConfig({ auth: true })
    const behindProxy = await serve(config, {
      mode: 'hosted',
      port: 0,
      publicUrl: `${HOSTED}/ignored/path`,
      ...quiet,
    })
    const plain = await serve(makeConfig({ auth: true }), { mode: 'hosted', port: 0, ...quiet })
    const call = (port: number) =>
      fetch(`http://127.0.0.1:${port}/v1/op/system.info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: HOSTED, Cookie: 'x=1' },
        body: '{}',
      })
    try {
      expect((await call(behindProxy.port)).status).toBe(200)
      expect((await call(plain.port)).status).toBe(403)
    } finally {
      await behindProxy.close()
      await plain.close()
    }
  })

  it('refuses a publicUrl that is not an http address', async () => {
    await expect(
      serve(makeConfig({ auth: true }), { mode: 'hosted', port: 0, publicUrl: 'ftp://x' }),
    ).rejects.toThrow(/http or https/)
  })
})

describe('OpenAPI', () => {
  async function document(handler: ReturnType<typeof createHandler>, headers: Record<string, string> = {}) {
    const response = await handler(new Request(`${HOSTED}${OPENAPI_PATH}`, { headers }))
    expect(response.status).toBe(200)
    return { response, doc: (await response.json()) as Record<string, any> }
  }

  it('lists the routes and the operations the caller may run', async () => {
    const handler = createHandler(makeConfig({ auth: true }), { mode: 'hosted', ...quiet })
    const anonymous = (await document(handler)).doc
    const editor = (await document(handler, editorHeaders)).doc

    expect(anonymous.openapi).toBe('3.1.0')
    expect(anonymous.paths['/v1/op/documents.query']).toBeDefined()
    expect(anonymous.paths['/v1/op/documents.create']).toBeUndefined()
    expect(anonymous.paths['/v1/query'].get.parameters[0].name).toBe('q')
    expect(anonymous.paths['/v1/documents/{id}']).toBeDefined()
    expect(anonymous.paths['/mcp']).toBeUndefined()

    const create = editor.paths['/v1/op/documents.create'].post
    expect(create).toMatchObject({
      operationId: 'documents_create',
      tags: ['documents'],
      'x-vandra-mutates': true,
      'x-vandra-permission': expect.any(String),
    })
    expect(create.requestBody.content['application/json'].schema.properties.type).toBeDefined()
    expect(editor.paths['/v1/assets'].put).toBeDefined()
    await handler.close()
  })

  it('describes upload by url and leaves out what only in-process callers can send', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', ...quiet })
    const { doc } = await document(handler, { Host: 'localhost:4321' })
    const upload = doc.paths['/v1/op/assets.upload'].post.requestBody.content['application/json'].schema
    expect(upload.properties.body).toBeUndefined()
    expect(upload.properties.url).toBeDefined()
    expect(upload.required ?? []).not.toContain('body')
    const get = doc.paths['/v1/op/assets.get'].post.requestBody.content['application/json'].schema
    expect(get.properties.content.enum).toEqual(['base64'])
    await handler.close()
  })

  it('names the mount point as the server and answers a matching ETag with 304', async () => {
    const handler = createHandler(makeConfig({ auth: true }), { mode: 'hosted', basePath: '/cms', ...quiet })
    const first = await handler(new Request(`${HOSTED}/cms${OPENAPI_PATH}`))
    const doc = await first.json()
    expect(doc.servers).toEqual([{ url: '/cms' }])
    const tag = first.headers.get('etag')!
    expect(tag).toBeTruthy()
    const again = await handler(
      new Request(`${HOSTED}/cms${OPENAPI_PATH}`, { headers: { 'If-None-Match': tag } }),
    )
    expect(again.status).toBe(304)
    const wrong = await handler(new Request(`${HOSTED}/cms${OPENAPI_PATH}`, { method: 'POST' }))
    expect(wrong.status).toBe(405)
    await handler.close()
  })
})

describe('the /mcp mount', () => {
  function withMcp() {
    const seen: Request[] = []
    let closed = false
    let given: Host | undefined
    const handler = createHandler(makeConfig({ auth: true, origins: ['https://agent.example'] }), {
      mode: 'hosted',
      basePath: '/cms',
      ...quiet,
      mcp: (host): McpMount => {
        given = host
        return {
          async handle(request) {
            seen.push(request)
            return new Response('{"jsonrpc":"2.0"}', {
              headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 's1' },
            })
          },
          async close() {
            closed = true
          },
        }
      },
    })
    return { handler, seen, closed: () => closed, given: () => given }
  }

  it('is a 404 when nothing is mounted', async () => {
    const handler = createHandler(makeConfig({ auth: true }), { mode: 'hosted', ...quiet })
    const response = await handler(post(`${HOSTED}/mcp`, {}))
    expect(response.status).toBe(404)
    expect((await response.json()).error.message).toMatch(/MCP over HTTP is not enabled/)
  })

  it('hands every method at /mcp to the mount, which gets the handler’s host', async () => {
    const { handler, seen, given } = withMcp()
    expect(given()).toBe(handler.host)
    for (const method of ['POST', 'GET', 'DELETE']) {
      const response = await handler(new Request(`${HOSTED}/cms/mcp`, { method, headers: editorHeaders }))
      expect(response.status).toBe(200)
    }
    expect(seen.map((request) => request.method)).toEqual(['POST', 'GET', 'DELETE'])
    expect((await handler(new Request(`${HOSTED}/mcp`, { method: 'POST' }))).status).toBe(404)
  })

  it('passes OPTIONS and foreign origins to the mount, which owns CORS, and adds no headers of its own', async () => {
    const { handler, seen } = withMcp()
    const preflight = await handler(
      new Request(`${HOSTED}/cms/mcp`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://agent.example', 'Access-Control-Request-Method': 'POST' },
      }),
    )
    expect(preflight.status).toBe(200)
    const allowed = await handler(
      new Request(`${HOSTED}/cms/mcp`, { method: 'POST', headers: { Origin: 'https://agent.example' } }),
    )
    expect(allowed.headers.get('access-control-allow-origin')).toBeNull()
    expect(seen.map((request) => request.method)).toEqual(['OPTIONS', 'POST'])
  })

  it('still applies the Host check of a local server first', async () => {
    let called = false
    const handler = createHandler(makeConfig(), {
      mode: 'local',
      ...quiet,
      mcp: () => ({
        handle: async () => {
          called = true
          return new Response('{}')
        },
      }),
    })
    const response = await handler(
      new Request('http://evil.example/mcp', { method: 'POST', headers: { Host: 'evil.example' } }),
    )
    expect(response.status).toBe(403)
    expect(called).toBe(false)
    await handler.close()
  })

  it('is listed in the OpenAPI document and closed with the handler', async () => {
    const { handler, closed } = withMcp()
    const doc = await (await handler(new Request(`${HOSTED}/cms${OPENAPI_PATH}`))).json()
    expect(doc.paths['/mcp']).toBeDefined()
    await handler.close()
    expect(closed()).toBe(true)
  })
})

/** An asset store that signs uploads to a bucket. The test plays the browser by putting the file itself. */
function signingAssets(): AssetStore & { asked: string[] } {
  const root = assetsDir()
  const base = fsAssets({
    dir: join(root, 'media'),
    stagingDir: join(root, 'staging'),
    baseUrl: '/media',
    allowSvg: true,
  })
  const asked: string[] = []
  return {
    ...base,
    name: 'signing-test',
    capabilities: { ...base.capabilities, signedUpload: true },
    asked,
    async signedUploadUrl(key, meta): Promise<SignedUpload> {
      asked.push(key)
      return {
        url: `https://bucket.example/${key}?signature=abc`,
        method: 'PUT',
        headers: { 'Content-Type': meta.mimeType },
      }
    },
  }
}

describe('the signed upload flow over HTTP', () => {
  it('runs requestUpload, an upload straight to the store, then completeUpload', async () => {
    const assets = signingAssets()
    const handler = createHandler(
      defineConfig({ schema, store: memoryStore(), assets, plugins: [testAuth] }),
      { mode: 'hosted', ...quiet },
    )
    const file = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const hash = `sha256:${createHash('sha256').update(file).digest('hex')}`
    const input = { filename: 'logo.svg', mimeType: 'image/svg+xml', size: file.byteLength, hash }

    const anonymous = await handler(post(`${HOSTED}/v1/op/assets.requestUpload`, input))
    expect(anonymous.status).toBe(401)

    const requested = await handler(post(`${HOSTED}/v1/op/assets.requestUpload`, input, editorHeaders))
    expect(requested.status).toBe(200)
    expect(requested.headers.get('cache-control')).toBe('no-store')
    const step1 = await requested.json()
    expect(step1).toMatchObject({
      existing: false,
      upload: { method: 'PUT', headers: { 'Content-Type': 'image/svg+xml' } },
    })
    expect(step1.upload.url).toMatch(/^https:\/\/bucket\.example\//)

    // Completing before the file is there says what to do.
    const early = await handler(post(`${HOSTED}/v1/op/assets.completeUpload`, input, editorHeaders))
    expect(early.status).toBe(404)

    await assets.put(assets.asked[0]!, file, { mimeType: input.mimeType, size: file.byteLength })
    const completed = await handler(
      post(`${HOSTED}/v1/op/assets.completeUpload`, { ...input, id: 'logo' }, editorHeaders),
    )
    expect(completed.status).toBe(200)
    expect((await completed.json()).asset).toMatchObject({ _id: 'logo', hash })

    // The file is a draft: the editor gets it at the asset route, nobody else does.
    const mine = await handler(new Request(`${HOSTED}/v1/assets/logo`, { headers: editorHeaders }))
    expect(mine.status).toBe(200)
    expect(mine.headers.get('content-type')).toBe('image/svg+xml')
    expect(mine.headers.get('content-security-policy')).toContain('sandbox')
    expect((await handler(new Request(`${HOSTED}/v1/assets/logo`))).status).toBe(404)

    // Asking again for the same file needs no upload.
    const again = await (
      await handler(post(`${HOSTED}/v1/op/assets.requestUpload`, input, editorHeaders))
    ).json()
    expect(again).toMatchObject({ existing: true, asset: { _id: 'logo' } })

    const doc = await (
      await handler(new Request(`${HOSTED}${OPENAPI_PATH}`, { headers: editorHeaders }))
    ).json()
    expect(doc.paths['/v1/op/assets.requestUpload']).toBeDefined()
    expect(doc.paths['/v1/op/assets.completeUpload']).toBeDefined()
    await handler.close()
  })
})

describe('onError', () => {
  it('is not told about expected unsupported answers, only real faults', async () => {
    const reported: unknown[] = []
    const handler = createHandler(makeConfig({ auth: true }), {
      mode: 'hosted',
      onError: (error) => reported.push(error),
    })
    // No preview settings: documents.preview is not available.
    const response = await handler(
      post(`${HOSTED}/v1/op/documents.preview`, { id: 'x' }, { Authorization: `Bearer ${EDITOR_TOKEN}` }),
    )
    expect([404, 501]).toContain(response.status)
    const byUrl = await handler(
      post(`${HOSTED}/v1/op/assets.upload`, { url: 'https://example.com/a.png' }, editorHeaders),
    )
    expect(byUrl.status).toBe(501)
    expect(reported).toEqual([])
    await handler.close()
  })
})
