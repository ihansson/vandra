/**
 * M2 exit criterion (spec section 12): "The same example project runs
 * unchanged in modes A, C and D, verified by one end-to-end suite run against
 * each." The project is examples/hosted. Every mode below runs a copy of it
 * with nothing changed but the environment, through the real CLI or the
 * project's own app, and then the same suite over HTTP.
 *
 * Modes C and D run on SQLite always, and on Postgres too when
 * VANDRA_TEST_POSTGRES_URL names a server (CI sets one).
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { newToken } from '@vandracms/auth-token'
import { createClient } from '@vandracms/client'
import { imageFrame } from '@vandracms/client/image'
import { imageSigner } from '@vandracms/images'
import type { Schema } from 'vandra-example-hosted/schema.ts'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { copyProject, type Running } from './harness.ts'
import { IMAGES_SECRET, MODES, TOKEN } from './modes.ts'

// The smallest valid PNG: one transparent pixel.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

/** Calls MCP's JSON-RPC over streamable HTTP and returns the result. */
async function mcp(url: string, method: string, params: unknown, headers: Record<string, string>) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'Mcp-Protocol-Version': '2025-06-18',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const text = await response.text()
  expect(response.status, text).toBe(200)
  // JSON, or one server-sent event holding it.
  const json = text.trimStart().startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? text)
  const body = JSON.parse(json) as { result?: any; error?: unknown }
  expect(body.error).toBeUndefined()
  return body.result
}

for (const mode of MODES) {
  describe(`mode ${mode.name}`, () => {
    let project: Awaited<ReturnType<typeof copyProject>>
    let running: Running
    let cleanup: (() => Promise<void>) | undefined
    let api: string
    const auth: Record<string, string> = mode.kind === 'hosted' ? { Authorization: `Bearer ${TOKEN}` } : {}
    const editor = () =>
      createClient<Schema>({ url: api, ...(mode.kind === 'hosted' ? { token: TOKEN } : {}) })
    const visitor = () => createClient<Schema>({ url: api })

    beforeAll(async () => {
      project = await copyProject()
      const started = await mode.start(project.dir)
      running = started.running
      cleanup = started.cleanup
      api = `${running.origin}${mode.basePath}`
    })

    afterAll(async () => {
      await running?.stop()
      await cleanup?.()
      await project?.remove()
    })

    test('reports how it runs', async () => {
      const info = await visitor().system.info()
      expect(info.mode).toBe(mode.kind)
      if (mode.kind === 'hosted') {
        expect(info.publicRead).toBe(true)
        expect(info.actor.anonymous).toBe(true)
      }
    })

    test('answers queries over the published content the project started with', async () => {
      const client = visitor()
      const pages = await client.from('page').select({ _id: true, title: true, slug: true }).orderBy('title')
      expect(pages).toEqual([
        { _id: 'about', title: 'About', slug: 'about' },
        { _id: 'home', title: 'Home', slug: 'home' },
      ])
      const settings = await client.singleton('settings').select({
        title: true,
        homepage: { _id: true, title: true },
        navigation: { title: true },
      })
      expect(settings).toEqual({
        title: 'Vandra example',
        homepage: { _id: 'home', title: 'Home' },
        navigation: [{ title: 'Home' }, { title: 'About' }],
      })
    })

    test('makes published reads cacheable, with an ETag and cache tags', async () => {
      const url = `${api}/v1/documents/home`
      const first = await fetch(url)
      expect(first.status).toBe(200)
      const etag = first.headers.get('etag')
      expect(etag).toBeTruthy()
      expect(first.headers.get('vandra-cache-tags')).toContain('id:home')
      expect(((await first.json()) as { document: { title: string } }).document.title).toBe('Home')
      const again = await fetch(url, { headers: { 'If-None-Match': etag! } })
      expect(again.status).toBe(304)
    })

    test('keeps a draft out of published reads until it is published', async () => {
      const client = editor()
      await client.documents.create({
        type: 'page',
        id: 'news',
        document: { title: 'News', slug: 'news', description: 'Written by the end-to-end suite.' },
      })
      const published = () => visitor().from('page').select({ _id: true }).orderBy('title')
      expect((await published()).map((page) => page._id)).toEqual(['about', 'home'])
      const drafts = await client.from('page').select({ _id: true }).orderBy('title').perspective('draft')
      expect(drafts.map((page) => page._id)).toEqual(['about', 'home', 'news'])

      const { published: done } = await client.documents.publish({ documents: [{ id: 'news' }] })
      expect(done.map((entry) => entry.id)).toEqual(['news'])
      expect((await published()).map((page) => page._id)).toEqual(['about', 'home', 'news'])
    })

    test('uploads a file, publishes it with the page that uses it, and serves it', async () => {
      const upload = await fetch(`${api}/v1/assets?filename=pixel.png&mimeType=image/png`, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png', 'Vandra-Upload': '1', ...auth },
        body: PNG,
      })
      const uploaded = (await upload.json()) as { asset: { _id: string } }
      expect(upload.status, JSON.stringify(uploaded)).toBe(201)

      const client = editor()
      const { document } = await client.documents.get({ id: 'about', perspective: 'draft' })
      await client.documents.patch({ type: 'page', id: 'about', ifRev: document!._rev }, (p) =>
        p.set('image', { _ref: uploaded.asset._id, alt: 'One pixel' }),
      )
      await client.documents.publish({ documents: [{ id: 'about' }] })

      const page = await visitor().from('page').select({ image: true }).byId('about')
      const image = page?.image as { url?: string; alt?: string } | null | undefined
      expect(image?.alt).toBe('One pixel')
      expect(image?.url).toBeTruthy()
      const file = await fetch(new URL(image!.url!, `${running.origin}/`))
      expect(file.status).toBe(200)
      expect(file.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG)
    })

    test('measures an upload made outside the Studio, and serves it resized at a signed address', async () => {
      const page = await visitor().from('page').select({ image: true }).byId('about')
      const image = page!.image as {
        _ref: string
        url: string
        width?: number
        height?: number
        lqip?: string
      }
      // Filled by @vandracms/images, since the upload above gave no size.
      expect([image.width, image.height]).toEqual([1, 1])
      expect(image.lqip).toMatch(/^data:image\/webp;base64,/)

      const signer = imageSigner({ secret: IMAGES_SECRET, base: api })
      const url = await signer.url(imageFrame(image, { width: 8, height: 8 }), { format: 'webp' })
      const resized = await fetch(url)
      expect(resized.status).toBe(200)
      expect(resized.headers.get('content-type')).toBe('image/webp')
      // vandra dev runs every request as the local user, so nothing is cached in public there.
      expect(resized.headers.get('cache-control')).toBe(
        mode.kind === 'hosted' ? 'public, max-age=31536000, immutable' : 'private, no-store',
      )
      const bytes = Buffer.from(await resized.arrayBuffer())
      expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP')
      expect((await fetch(url.replace(/\?t=.*/, '?w=8'))).status).toBe(403)
    })

    test('refuses a write made with a revision that is no longer current', async () => {
      const client = editor()
      await client.documents.patch({ type: 'page', id: 'news' }, (p) => p.set('title', 'News, first'))
      const { document } = await client.documents.get({ id: 'news', perspective: 'draft' })
      await client.documents.patch({ type: 'page', id: 'news' }, (p) => p.set('title', 'News, second'))
      await expect(
        client.documents.patch({ type: 'page', id: 'news', ifRev: document!._rev }, (p) =>
          p.set('description', 'Too late'),
        ),
      ).rejects.toMatchObject({ code: 'conflict' })
    })

    test('lets an agent work through MCP over HTTP', async () => {
      const url = `${api}/mcp`
      await mcp(
        url,
        'initialize',
        { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } },
        auth,
      )
      const { tools } = (await mcp(url, 'tools/list', {}, auth)) as { tools: { name: string }[] }
      const names = tools.map((tool) => tool.name)
      expect(names).toEqual(
        expect.arrayContaining(['documents_query', 'documents_create', 'documents_publish']),
      )

      const created = await mcp(
        url,
        'tools/call',
        {
          name: 'documents_create',
          arguments: {
            type: 'page',
            id: 'from-agent',
            document: { title: 'From an agent', slug: 'from-agent' },
          },
        },
        auth,
      )
      expect(created.isError).not.toBe(true)
      const published = await mcp(
        url,
        'tools/call',
        { name: 'documents_publish', arguments: { documents: [{ id: 'from-agent' }] } },
        auth,
      )
      expect(published.isError).not.toBe(true)
      const page = await visitor().from('page').select({ title: true }).byId('from-agent')
      expect(page?.title).toBe('From an agent')
    })

    test('describes its operations in OpenAPI', async () => {
      const response = await fetch(`${api}/v1/openapi.json`, { headers: auth })
      expect(response.status).toBe(200)
      const document = (await response.json()) as { openapi: string; paths: Record<string, unknown> }
      expect(document.openapi).toMatch(/^3\.1/)
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining(['/v1/op/documents.query', '/v1/op/documents.publish']),
      )
    })

    test('serves the Studio, pointed at its own API', async () => {
      const response = await fetch(`${api}/studio/`)
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain(`<meta name="vandra-api" content="${mode.basePath || '/'}"`)
    })

    if (mode.kind === 'hosted') {
      test('lets an anonymous visitor read published content and nothing more', async () => {
        const client = visitor()
        await expect(
          client.documents.create({ type: 'page', document: { title: 'Nope', slug: 'nope' } }),
        ).rejects.toMatchObject({ code: 'unauthenticated' })
        await expect(client.from('page').select({ _id: true }).perspective('draft')).rejects.toMatchObject({
          code: expect.stringMatching(/^(unauthenticated|forbidden)$/),
        })
        const mcpAnonymous = await fetch(`${api}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        })
        expect(mcpAnonymous.status).toBe(401)
        const wrongToken = createClient<Schema>({ url: api, token: newToken('admin') })
        await expect(wrongToken.system.info()).rejects.toMatchObject({ code: 'unauthenticated' })
      })
    }

    if (mode.kind === 'local') {
      test('keeps drafts on this machine and writes published content to content/', async () => {
        const file = JSON.parse(
          await readFile(path.join(project.dir, 'content', 'page', 'news.json'), 'utf8'),
        )
        expect(file).toMatchObject({ _id: 'news', _type: 'page', slug: 'news' })
        // The draft saved after publishing is still only a draft.
        expect(file.title).toBe('News')
      })
    }

    if (mode.site) {
      test("renders the app's own pages from content read in-process", async () => {
        const home = await fetch(`${running.origin}/`)
        expect(home.status).toBe(200)
        const html = await home.text()
        expect(html).toContain('<h1>Home</h1>')
        expect(html).toContain('<a href="/about">About</a>')
        const news = await fetch(`${running.origin}/news`)
        expect(news.status).toBe(200)
        expect(await news.text()).toContain('<h1>News</h1>')
        expect((await fetch(`${running.origin}/missing`)).status).toBe(404)
      })
    }
  })
}
