/**
 * The Studio has no private API (spec sections 01 and 02, and an exit
 * criterion of M2): every request it makes is a registered operation. Checked
 * two ways. The source is read for every way out of the page, and every
 * operation name in it. Then everything the Studio does is run over HTTP
 * against `@vandra/server`, and each request is matched to the operation
 * behind its route.
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { type AssetStore, createHost, definePlugin } from '@vandra/core'
import { createHandler } from '@vandra/server'
import { memoryStore } from '@vandra/store-memory'
import { describe, expect, it } from 'vitest'
import { resolveActors, schema } from '../app/demo.js'
import {
  ActorNames,
  createApi,
  createHttpAdapter,
  DocumentSession,
  STUDIO_OPERATIONS,
  Uploader,
} from '../src/index.js'
import { setStep } from '../src/model.js'

const SRC = path.join(import.meta.dirname, '../src')
const ALLOWED = new Set<string>(STUDIO_OPERATIONS)

async function sources(dir = SRC): Promise<Array<{ file: string; text: string }>> {
  const out: Array<{ file: string; text: string }> = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await sources(full)))
    else if (/\.tsx?$/.test(entry.name))
      out.push({ file: path.relative(SRC, full), text: await readFile(full, 'utf8') })
  }
  return out
}

describe('the Studio source', () => {
  it('reaches the network only through the adapter', async () => {
    // `serve.ts` is the server half that hands out the static files. It makes no requests, but in
    // `vandra dev` with a `vandra.studio.ts` it writes a script into the page that listens to the
    // same server, under the Studio's own path, for a new build. That one listener is allowed.
    const found: string[] = []
    for (const { file, text: source } of await sources()) {
      const text =
        file === 'serve.ts'
          ? source.replace(`new EventSource('./$\{EVENTS}')`, 'the reload listener')
          : source
      for (const pattern of [
        /\bfetch\s*\(/,
        /XMLHttpRequest/,
        /\bWebSocket\b/,
        /\bEventSource\b/,
        /sendBeacon/,
      ])
        if (pattern.test(text)) found.push(`${file}: ${pattern}`)
    }
    expect(found).toEqual([])
  })

  it('names no operation outside the lists', async () => {
    const named = new Set<string>()
    for (const { text } of await sources()) {
      for (const match of text.matchAll(/api\[\s*'([^']+)'\s*\]/g)) named.add(match[1] as string)
      for (const match of text.matchAll(/\.call\(\s*'([^']+)'/g)) named.add(match[1] as string)
    }
    expect([...named].filter((name) => !ALLOWED.has(name))).toEqual([])
    // And every listed operation is used somewhere, so the lists say what the Studio does.
    expect(STUDIO_OPERATIONS.filter((name) => !named.has(name))).toEqual([])
  })
})

const UPLOADS = 'http://files.test/upload/'

/** Files in memory, for `assets.upload` over HTTP, and signed uploads to `UPLOADS`. */
function memoryAssets(files = new Map<string, Uint8Array>()): AssetStore {
  return {
    name: 'test',
    capabilities: { signedUpload: true },
    async signedUploadUrl(key, meta) {
      return {
        url: UPLOADS + encodeURIComponent(key),
        method: 'PUT',
        headers: { 'Content-Type': meta.mimeType, 'X-Hash': meta.hash ?? '' },
      }
    },
    async stat(key) {
      const bytes = files.get(key)
      return bytes ? { size: bytes.byteLength } : null
    },
    async put(key, body) {
      files.set(
        key,
        body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer()),
      )
    },
    async get(key) {
      const bytes = files.get(key)
      return bytes ? new Blob([bytes as BlobPart]).stream() : null
    },
    async delete(key) {
      files.delete(key)
    },
    async url(key) {
      return `/files/${key}`
    },
  }
}

/** The operation a server route runs. `undefined` for a route that runs none. */
function operationOf(method: string, url: URL): string | undefined {
  const route = url.pathname
  if (route.startsWith('/v1/op/') && method === 'POST')
    return decodeURIComponent(route.slice('/v1/op/'.length))
  if (route === '/v1/query' && (method === 'GET' || method === 'POST')) return 'documents.query'
  if (route.startsWith('/v1/documents/') && method === 'GET') return 'documents.get'
  if (route === '/v1/assets' && method === 'PUT') return 'assets.upload'
  return undefined
}

async function overHttp() {
  const files = new Map<string, Uint8Array>()
  const host = createHost(
    {
      schema,
      store: memoryStore(),
      assets: memoryAssets(files),
      preview: {
        urls: { person: (doc) => `/people/${doc._id}` },
        secret: 'a preview secret of 32 characters or more',
      },
      // Names come from the auth plugins, through the host.
      plugins: [definePlugin({ name: 'auth-demo', auth: { authenticate: () => null, resolveActors } })],
    },
    { mode: 'local' },
  )
  const handler = createHandler(host)
  const requests: Array<{ method: string; url: URL; operation: string | undefined }> = []
  /** Files sent straight to the asset store, which are not requests to this server. */
  const transfers: Array<{ method: string; url: string; credentials: RequestCredentials }> = []
  const adapter = createHttpAdapter({
    url: 'http://localhost:4321',
    fetch: async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (request.url.startsWith(UPLOADS)) {
        transfers.push({
          method: request.method,
          url: request.url,
          credentials: init?.credentials ?? 'same-origin',
        })
        files.set(
          decodeURIComponent(request.url.slice(UPLOADS.length)),
          new Uint8Array(await request.arrayBuffer()),
        )
        return new Response(null, { status: 200 })
      }
      requests.push({ method: request.method, url, operation: operationOf(request.method, url) })
      return handler(request)
    },
  })
  const registered = new Set(host.core.operations.list().map((operation) => operation.name))
  return { adapter, api: createApi(adapter), requests, transfers, registered }
}

/** What the Studio does, screen by screen, through its own classes and its typed calls. */
async function useEverything(setup: Awaited<ReturnType<typeof overHttp>>) {
  const { api, adapter } = setup
  // Starting up.
  await api['system.info']({})
  await api['schema.get']({})
  await api['system.capabilities']({})
  // The caller's roles, asked for when a schema condition tests $role.
  await api['system.permissions']({})
  // A list and the drafts count.
  await api['documents.query']({ from: 'person', perspective: 'draft', raw: true, limit: 25, count: true })
  // A new document, typed into, saved, published.
  const created: string[] = []
  const session = new DocumentSession({
    api,
    drafts: true,
    debounceMs: 1,
    create: { type: 'person' },
    onCreated: (id) => created.push(id),
  })
  session.change(setStep(session.getState().doc, ['name'], 'Ada'))
  await session.flush()
  const id = created[0] as string
  await api['documents.publish']({ documents: [{ id }] })
  await session.reload()
  session.change(setStep(session.getState().doc, ['role'], 'Editor'))
  await session.flush()
  await api['documents.discardDraft']({ id })
  // History, actor names and restore.
  const history = await api['documents.history']({ id, content: true, limit: 100 })
  await new ActorNames(adapter).resolve(history.entries.map((entry) => entry.actor))
  const first = history.entries.find((entry) => entry.document)
  await api['documents.restore']({ id, rev: first?.rev as string })
  // A translation, unpublish and delete.
  const page = await api['documents.create']({ type: 'page', locale: 'en', document: { title: 'Home' } })
  await api['documents.publish']({ documents: [{ id: page.document._id }] })
  const german = await api['documents.createTranslation']({ id: page.document._id, locale: 'de' })
  await api['documents.unpublish']({ id: page.document._id })
  await api['documents.delete']({ id: german.document._id })
  // Preview and "used by".
  await api['documents.preview']({ id })
  await api['documents.usedBy']({ id, limit: 50 })
  // The media library: straight to the asset store, and through the server where it takes none.
  const uploaded = await new Uploader(api, adapter).upload({
    file: new Blob(['hello']),
    filename: 'a.txt',
    mimeType: 'text/plain',
  })
  await api['assets.get']({ id: uploaded.asset._id })
  const { transfer: _none, ...plain } = adapter
  await new Uploader(api, plain).upload({ file: new Blob(['hello again']), filename: 'b.txt' })
}

describe('the Studio over HTTP', () => {
  it('uses only registered operations, and every one it lists', async () => {
    const setup = await overHttp()
    await useEverything(setup)
    const unknown = setup.requests.filter(
      (request) => request.operation === undefined || !setup.registered.has(request.operation),
    )
    expect(unknown.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([])
    const used = new Set(setup.requests.map((request) => request.operation))
    expect([...ALLOWED].filter((name) => !used.has(name))).toEqual([])
    // The one request that is not an operation: the file, to the address the server signed, without credentials.
    expect(setup.transfers).toEqual([
      { method: 'PUT', url: expect.stringMatching(/^http:\/\/files\.test\/upload\//), credentials: 'omit' },
    ])
  })
})
