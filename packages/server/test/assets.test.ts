import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createHandler, fetchDownload, isPrivateAddress } from '../src/index.js'
import { downloadUrl, serve } from '../src/node.js'
import { EDITOR_TOKEN, LOCAL, makeConfig, post } from './fixtures.js'

const quiet = { onError: () => {} }
const editorHeaders = { Authorization: `Bearer ${EDITOR_TOKEN}` }

function put(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'PUT',
    headers: { 'Vandra-Upload': '1', 'Content-Type': 'text/plain', ...headers },
    body,
  })
}

let servers: Array<{ close(): unknown }> = []
afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()))
  servers = []
})

/** A plain file server on 127.0.0.1, standing in for a site to download from. */
async function fileServer(): Promise<string> {
  const server: Server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/pic.png' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'image/png' })
    res.end(Buffer.from([1, 2, 3, 4]))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(resolve)) })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('uploads', () => {
  it('takes a streamed body at PUT /v1/assets with the other inputs in the query string', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', ...quiet })
    const fields = encodeURIComponent(JSON.stringify({ alt: 'A note' }))
    const first = await handler(put(`${LOCAL}/v1/assets?filename=note.txt&id=note&fields=${fields}`, 'hello'))
    expect(first.status).toBe(201)
    const body = await first.json()
    expect(body.asset).toMatchObject({
      _id: 'note',
      filename: 'note.txt',
      mimeType: 'text/plain',
      alt: 'A note',
    })
    // Unpublished, so not yet at the store's public path.
    expect(body.url).toBe('/v1/assets/note')

    const again = await handler(put(`${LOCAL}/v1/assets?filename=note.txt`, 'hello'))
    expect(again.status).toBe(200)
    expect((await again.json()).existing).toBe(true)
  })

  it('hands out its own route for unpublished files, below where the API is mounted', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', basePath: '/cms', ...quiet })
    const up = await (await handler(put(`${LOCAL}/cms/v1/assets?filename=a.txt&id=a`, 'hi'))).json()
    expect(up.url).toBe('/cms/v1/assets/a')
    const file = await handler(new Request(`${LOCAL}${up.url}`))
    expect(await file.text()).toBe('hi')
    expect(file.headers.get('content-security-policy')).toContain('sandbox')
    // The store's own path still answers, where this server is what serves it.
    const key = `${String(up.asset.hash).slice('sha256:'.length)}.txt`
    expect(await (await handler(new Request(`${LOCAL}/media/${key}`))).text()).toBe('hi')
    expect((await handler(new Request(`${LOCAL}/cms/v1/assets/nothing`))).status).toBe(404)
    expect((await handler(post(`${LOCAL}/cms/v1/assets/a`, {}))).status).toBe(405)
    expect((await handler(post(`${LOCAL}/media/v1/op/system.info`, {}))).status).toBe(404)
  })

  it('serves every file through its route when published content is not public', async () => {
    const handler = createHandler(makeConfig({ auth: true, publicRead: false }), { mode: 'hosted', ...quiet })
    const up = await (
      await handler(put(`${LOCAL}/v1/assets?filename=a.txt&id=a`, 'secret', editorHeaders))
    ).json()
    await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'a' }] }, editorHeaders))
    const got = await (await handler(post(`${LOCAL}/v1/op/assets.get`, { id: 'a' }, editorHeaders))).json()
    expect(got.url).toBe('/v1/assets/a')
    expect(up.url).toBe('/v1/assets/a')
    expect((await handler(new Request(`${LOCAL}/v1/assets/a`))).status).toBe(401)
    const asEditor = await handler(new Request(`${LOCAL}/v1/assets/a`, { headers: editorHeaders }))
    expect(await asEditor.text()).toBe('secret')
    expect(asEditor.headers.get('cache-control')).toBe('private, no-store')
  })

  it('needs Vandra-Upload: 1 and a filename', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', ...quiet })
    const noHeader = await handler(
      new Request(`${LOCAL}/v1/assets?filename=a.txt`, { method: 'PUT', body: 'x' }),
    )
    expect(noHeader.status).toBe(400)
    const noName = await handler(put(`${LOCAL}/v1/assets`, 'x'))
    expect(noName.status).toBe(400)
    expect((await noName.json()).error.path).toBeUndefined()
  })

  it('serves files at the asset store’s path, to those who may read the asset', async () => {
    const handler = createHandler(makeConfig({ auth: true }), { mode: 'hosted', ...quiet })
    const up = await (
      await handler(put(`${LOCAL}/v1/assets?filename=a.txt&id=a`, 'hello', editorHeaders))
    ).json()

    // A new upload is a draft until something that uses it is published.
    expect((await handler(new Request(`${LOCAL}${up.url}`))).status).toBe(404)
    const asEditor = await handler(new Request(`${LOCAL}${up.url}`, { headers: editorHeaders }))
    expect(asEditor.status).toBe(200)
    expect(await asEditor.text()).toBe('hello')
    expect(asEditor.headers.get('cache-control')).toBe('private, no-store')
    expect(asEditor.headers.get('x-content-type-options')).toBe('nosniff')

    await handler(
      post(
        `${LOCAL}/v1/op/documents.create`,
        { type: 'person', id: 'ada', document: { name: 'Ada', photo: { _ref: 'a' } } },
        editorHeaders,
      ),
    )
    const published = await handler(
      post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'ada' }] }, editorHeaders),
    )
    expect(published.status).toBe(200)
    const anonymous = await handler(new Request(`${LOCAL}${up.url}`))
    expect(anonymous.status).toBe(200)
    expect(anonymous.headers.get('content-type')).toBe('text/plain')
    expect(anonymous.headers.get('cache-control')).toContain('immutable')
    expect((await handler(new Request(`${LOCAL}/media/${'f'.repeat(64)}.txt`))).status).toBe(404)
  })

  it('downloads a file for assets.upload with url, following redirects', async () => {
    const site = await fileServer()
    const handler = createHandler(makeConfig({ allowPrivateUrls: true }), {
      mode: 'local',
      download: downloadUrl,
      ...quiet,
    })
    const response = await handler(post(`${LOCAL}/v1/op/assets.upload`, { url: `${site}/redirect` }))
    expect(response.status).toBe(200)
    expect((await response.json()).asset).toMatchObject({
      filename: 'pic.png',
      mimeType: 'image/png',
      size: 4,
    })
  })

  it('refuses private addresses on a local server too, unless the project opts in', async () => {
    const site = await fileServer()
    for (const download of [downloadUrl, fetchDownload()]) {
      const handler = createHandler(makeConfig(), { mode: 'local', download, ...quiet })
      const response = await handler(post(`${LOCAL}/v1/op/assets.upload`, { url: `${site}/pic.png` }))
      expect(response.status).toBe(400)
      expect((await response.json()).error.message).toMatch(/uploads\.allowPrivateUrls/)
    }
  })

  it('takes the file name from Content-Disposition when there is one', async () => {
    const download = fetchDownload(
      (async () =>
        new Response(new Uint8Array([1]), {
          headers: { 'content-type': 'image/png', 'content-disposition': 'attachment; filename="cat.png"' },
        })) as unknown as typeof fetch,
    )
    const file = await download('https://example.com/get?id=1', { maxSize: 10, allowPrivate: false })
    expect(file).toMatchObject({ filename: 'cat.png', mimeType: 'image/png' })
    await expect(download('https://example.com/a', { maxSize: 0, allowPrivate: false })).rejects.toThrow(
      /limit/,
    )
    await expect(download('http://[::1]/a', { maxSize: 10, allowPrivate: false })).rejects.toThrow(
      /not a public address/,
    )
    await expect(download('http://LocalHost./a', { maxSize: 10, allowPrivate: false })).rejects.toThrow(
      /not a public address/,
    )
  })

  it('only downloads from public addresses on a hosted server', async () => {
    const site = await fileServer()
    const handler = createHandler(makeConfig({ auth: true }), {
      mode: 'hosted',
      download: downloadUrl,
      ...quiet,
    })
    const literal = await handler(
      post(`${LOCAL}/v1/op/assets.upload`, { url: `${site}/pic.png` }, editorHeaders),
    )
    expect(literal.status).toBe(400)
    expect((await literal.json()).error.message).toMatch(/not a public address/)
    const named = await handler(
      post(`${LOCAL}/v1/op/assets.upload`, { url: site.replace('127.0.0.1', 'localhost') }, editorHeaders),
    )
    expect(named.status).toBe(400)
    expect((await named.json()).error.message).toMatch(/not a public address/)
  })

  it('refuses upload by URL on a hosted server that was given no downloader', async () => {
    const handler = createHandler(makeConfig({ auth: true }), { mode: 'hosted', ...quiet })
    const response = await handler(
      post(`${LOCAL}/v1/op/assets.upload`, { url: 'https://example.com/a.png' }, editorHeaders),
    )
    expect(response.status).toBe(501)
    const { error } = await response.json()
    expect(error).toMatchObject({ code: 'unsupported', path: ['url'] })
    expect(error.message).toContain("downloadUrl` from '@vandracms/server/node'")
  })

  it('checks the upload permission before downloading anything', async () => {
    let downloads = 0
    const handler = createHandler(makeConfig({ auth: true }), {
      mode: 'hosted',
      download: async () => {
        downloads++
        return { bytes: new Uint8Array([1]) }
      },
      ...quiet,
    })
    const response = await handler(post(`${LOCAL}/v1/op/assets.upload`, { url: 'https://example.com/a.png' }))
    expect(response.status).toBe(403)
    expect(downloads).toBe(0)
  })

  it('knows private addresses', async () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '192.168.0.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
      '::ffff:a00:1',
      '[::1]',
      '::',
      '100.64.0.1',
      '172.31.255.255',
      '224.0.0.1',
      'fe80::1%en0',
      '64:ff9b::a00:1',
      '2001:db8::1',
      // Tunnels that wrap an IPv4 address: 6to4, Teredo and IPv4-translated.
      '2002:7f00:1::',
      '2002:a9fe:a9fe::',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '::ffff:0:7f00:1',
      'not an address',
      '1.2.3',
    ])
      expect(isPrivateAddress(address), address).toBe(true)
    for (const address of [
      '93.184.216.34',
      '172.32.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '::ffff:93.184.216.34',
      '2a00:1450:4001:82a::200e',
      '2001:4860:4860::8888',
    ])
      expect(isPrivateAddress(address), address).toBe(false)
  })
})

describe('serve', () => {
  it('answers real HTTP on 127.0.0.1', async () => {
    const running = await serve(makeConfig(), { port: 0, ...quiet })
    servers.push(running)
    expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const info = await fetch(`${running.url}/v1/op/system.info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect((await info.json()).mode).toBe('local')
    const upload = await fetch(`${running.url}/v1/assets?filename=a.txt`, {
      method: 'PUT',
      headers: { 'Vandra-Upload': '1', 'Content-Type': 'text/plain' },
      body: 'streamed',
    })
    expect(upload.status).toBe(201)
    const { url } = await upload.json()
    expect(await (await fetch(`${running.url}${url}`)).text()).toBe('streamed')
  })

  it('refuses to bind a local server beyond loopback', async () => {
    await expect(serve(makeConfig(), { port: 0, hostname: '0.0.0.0' })).rejects.toThrow(
      /only binds to localhost/,
    )
  })
})
