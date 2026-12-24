import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { type Actor, createCore, defineSchema, defineType, f, isVandraError } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BLOB_API_VERSION,
  type VercelBlobAssetsOptions,
  VercelBlobError,
  vercelBlobAssets,
} from '../src/index.js'
import { createFakeBlob, type FakeBlob } from './fake-blob.js'

const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

let fake: FakeBlob
let publicToken: string
let privateToken: string
beforeEach(() => {
  fake = createFakeBlob({ pageSize: 2 })
  publicToken = fake.createStore('PubStore', 'public')
  privateToken = fake.createStore('DraftStore', 'private')
})

/** A public store with a private drafts store, unless the options say otherwise. */
function store(options: Partial<VercelBlobAssetsOptions> = {}) {
  return vercelBlobAssets({
    access: 'public',
    token: publicToken,
    staging: { token: privateToken },
    client: fake.client,
    ...options,
  } as VercelBlobAssetsOptions)
}

function fileOf(text: string, mimeType = 'image/png') {
  const body = new TextEncoder().encode(text)
  const hex = createHash('sha256').update(body).digest('hex')
  return {
    body,
    hash: `sha256:${hex}`,
    key: `${hex}.png`,
    meta: { mimeType, size: body.byteLength, filename: 'photo.png', hash: `sha256:${hex}` },
  }
}

/** Moves the clock on for the store, `@vercel/blob` and the fake alike. */
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms)
afterEach(() => {
  vi.useRealTimers()
})

const names = (storeId: string) => [...fake.files(storeId).keys()].sort()
const text = async (stream: ReadableStream<Uint8Array> | null) =>
  stream ? new Response(stream).text() : null

describe('direct uploads', () => {
  it('lands in incoming/, and is admitted once its hash is checked', async () => {
    const blob = store()
    const file = fileOf('pretend png')
    const upload = await blob.signedUploadUrl!(file.key, file.meta)
    expect(upload.method).toBe('PUT')
    expect(upload.headers).toEqual({
      'x-api-version': BLOB_API_VERSION,
      'x-vercel-blob-access': 'private',
      'x-vercel-blob-store-id': 'DraftStore',
      'x-content-type': 'image/png',
    })
    expect(Date.parse(upload.expiresAt!) - Date.now()).toBeGreaterThan(890_000)
    const url = new URL(upload.url)
    expect(url.searchParams.get('pathname')).toBe(`incoming/${file.key}`)
    expect(url.searchParams.get('vercel-blob-maximum-size-in-bytes')).toBe(String(file.body.byteLength))

    expect(fake.upload(upload.url, { method: 'PUT', headers: upload.headers, body: file.body }).status).toBe(
      200,
    )
    expect(names('DraftStore')).toEqual([`incoming/${file.key}`])
    // Not a file of the store until it is checked.
    expect(await blob.get(file.key)).toBeNull()

    expect(await blob.stat(file.key)).toEqual({ size: file.body.byteLength })
    expect(names('DraftStore')).toEqual([`staging/${file.key}`])
    expect(names('PubStore')).toEqual([])
    expect(await text(await blob.get(file.key))).toBe('pretend png')
  })

  it('removes and refuses a file that does not match its hash', async () => {
    const blob = store()
    const file = fileOf('the real thing')
    const upload = await blob.signedUploadUrl!(file.key, file.meta)
    const other = new TextEncoder().encode('something else')
    fake.upload(upload.url, { method: 'PUT', headers: upload.headers, body: other })
    const refused = await blob.stat(file.key).catch((error) => error)
    expect(isVandraError(refused) && refused.code).toBe('validation')
    expect(refused.message).toMatch(/SHA-256/)
    expect(names('DraftStore')).toEqual([])
  })

  it('lets Blob refuse a larger file, another type, another path or a late upload', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const blob = store()
    const file = fileOf('exact')
    const upload = await blob.signedUploadUrl!(file.key, file.meta)
    const send = (init: Partial<{ headers: Record<string, string>; body: Uint8Array; url: string }>) =>
      fake.upload(init.url ?? upload.url, {
        method: 'PUT',
        headers: init.headers ?? upload.headers,
        body: init.body ?? file.body,
      }).status
    expect(send({ body: new TextEncoder().encode('exact, and more') })).toBe(400)
    expect(send({ headers: { ...upload.headers, 'x-content-type': 'text/html' } })).toBe(400)
    const elsewhere = new URL(upload.url)
    elsewhere.searchParams.set('pathname', 'media/evil.png')
    expect(send({ url: elsewhere.toString() })).toBe(403)
    advance(901_000)
    expect(send({})).toBe(403)
    expect(names('DraftStore')).toEqual([])
  })

  it('needs a key made from the hash and refuses kinds a browser would run', async () => {
    const blob = store()
    const file = fileOf('x')
    await expect(blob.signedUploadUrl!('photo.png', file.meta)).rejects.toThrow(/SHA-256/)
    await expect(blob.signedUploadUrl!(`${'ab'.repeat(32)}.html`, file.meta)).rejects.toThrow(/\.html/)
    await expect(blob.signedUploadUrl!(`${'ab'.repeat(32)}.svg`, file.meta)).rejects.toThrow(/allowSvg/)
    // An active type is signed as octet-stream, so Blob refuses the browser's text/html.
    const upload = await blob.signedUploadUrl!(file.key, { ...file.meta, mimeType: 'text/html' })
    expect(upload.headers['x-content-type']).toBe('application/octet-stream')
  })

  it('can be turned off', () => {
    const blob = store({ directUploads: false })
    expect(blob.capabilities.signedUpload).toBeUndefined()
    expect(blob.signedUploadUrl).toBeUndefined()
  })

  it('lands in the main store when there is no staging, and is checked all the same', async () => {
    const blob = store({ staging: false })
    const file = fileOf('public at once')
    const upload = await blob.signedUploadUrl!(file.key, file.meta)
    expect(upload.headers['x-vercel-blob-access']).toBe('public')
    fake.upload(upload.url, { method: 'PUT', headers: upload.headers, body: file.body })
    expect(await blob.stat(file.key)).toEqual({ size: file.body.byteLength })
    expect(names('PubStore')).toEqual([`media/${file.key}`])
  })
})

describe('reads', () => {
  it('gives plain public URLs from the store id, or from publicUrl', async () => {
    const file = fileOf('x')
    expect(await store().url(file.key)).toBe(
      `https://pubstore.public.blob.vercel-storage.com/media/${file.key}`,
    )
    expect(await store({ publicUrl: 'https://media.example.com/' }).url(file.key, { expiresIn: 60 })).toBe(
      `https://media.example.com/media/${file.key}`,
    )
    expect(store().capabilities.signedRead).toBeUndefined()
  })

  it('signs read URLs for a private store, reusing one grant', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const blob = store({ access: 'private', token: privateToken, staging: true })
    expect(blob.capabilities.signedRead).toBe(true)
    const file = fileOf('secret picture')
    await blob.put(file.key, file.body, file.meta)
    await blob.publish!(file.key)

    const url = await blob.url(file.key)
    expect(new URL(url).hostname).toBe('draftstore.private.blob.vercel-storage.com')
    expect(await fake.fetch(url).text()).toBe('secret picture')
    // The URL reads that one file only.
    const other = new URL(url)
    other.pathname = `/staging/${file.key}`
    expect(fake.fetch(other.toString()).status).toBe(403)

    await blob.url(file.key, { expiresIn: 60 })
    expect(fake.calls.issueSignedToken).toBe(1)
    advance(61_000)
    expect(fake.fetch(await blob.url(file.key, { expiresIn: 60 })).status).toBe(200)
    expect(fake.fetch(url).status).toBe(200)
    advance(3_600_000)
    expect(fake.fetch(url).status).toBe(403)
  })

  it('stores the content type and cache age, and refuses active content types', async () => {
    const blob = store({ staging: false })
    const file = fileOf('<script>', 'text/html')
    await blob.put(file.key, file.body, file.meta)
    const stored = fake.files('PubStore').get(`media/${file.key}`)!
    expect(stored.contentType).toBe('application/octet-stream')
    expect(stored.cacheControlMaxAge).toBe(31_536_000)
    await expect(blob.put('page.html', file.body, file.meta)).rejects.toThrow(/\.html/)
    const svg = store({ staging: false, allowSvg: true })
    await svg.put('a.svg', file.body, { ...file.meta, mimeType: 'image/svg+xml' })
    expect(fake.files('PubStore').get('media/a.svg')!.contentType).toBe('image/svg+xml')
  })

  it('sends large files in parts', async () => {
    const put = vi.fn(fake.client.put)
    const blob = store({ client: { ...fake.client, put } })
    const file = fileOf('big')
    await blob.put(file.key, new Blob([file.body]).stream(), { ...file.meta, size: 200 * 1024 * 1024 })
    expect(put.mock.calls[0]![2]).toMatchObject({ multipart: true, addRandomSuffix: false })
  })
})

describe('staging', () => {
  it('copies across stores through the server, and lists keys once', async () => {
    const blob = store()
    const a = fileOf('a')
    const b = fileOf('b')
    await blob.put(a.key, a.body, a.meta)
    await blob.put(b.key, new Blob([b.body]).stream(), b.meta)
    expect(names('DraftStore')).toEqual([`staging/${a.key}`, `staging/${b.key}`].sort())
    expect(await blob.isPublished!(a.key)).toBe(false)

    await blob.publish!(a.key)
    expect(names('PubStore')).toEqual([`media/${a.key}`])
    expect(fake.files('PubStore').get(`media/${a.key}`)!.contentType).toBe('image/png')
    expect(fake.calls.copy).toBeUndefined()
    expect(await blob.isPublished!(a.key)).toBe(true)

    // Putting a published file again sends nothing.
    const puts = fake.calls.put
    await blob.put(a.key, a.body, a.meta)
    expect(fake.calls.put).toBe(puts)

    const leftover = fileOf('left over')
    const upload = await blob.signedUploadUrl!(leftover.key, leftover.meta)
    fake.upload(upload.url, { method: 'PUT', headers: upload.headers, body: leftover.body })
    const keys: string[] = []
    for await (const key of blob.keys!()) keys.push(key)
    expect(keys.sort()).toEqual([a.key, b.key, leftover.key].sort())

    await blob.unpublish!(a.key)
    expect(names('PubStore')).toEqual([])
    await blob.delete(leftover.key)
    expect(names('DraftStore')).toEqual([`staging/${a.key}`, `staging/${b.key}`].sort())
  })

  it("copies on Blob's side within one private store", async () => {
    const blob = store({ access: 'private', token: privateToken, staging: true })
    const file = fileOf('a')
    await blob.put(file.key, file.body, file.meta)
    await blob.publish!(file.key)
    expect(fake.calls.copy).toBe(1)
    expect(names('DraftStore')).toEqual([`media/${file.key}`])
    expect(fake.files('DraftStore').get(`media/${file.key}`)!).toMatchObject({
      contentType: 'image/png',
      cacheControlMaxAge: 31_536_000,
    })
  })

  it('refuses to publish a file that is not there', async () => {
    await expect(store().publish!(fileOf('gone').key)).rejects.toThrow(/missing/)
  })
})

describe('options and errors', () => {
  const env = { ...process.env }
  afterEach(() => {
    process.env = { ...env }
  })

  it('checks its options', () => {
    expect(() => vercelBlobAssets({} as VercelBlobAssetsOptions)).toThrow(/access/)
    expect(() => store({ staging: undefined })).toThrow(/private store for unpublished uploads/)
    expect(() => store({ staging: true })).toThrow(/public store cannot keep/)
    expect(() => store({ staging: {} })).toThrow(/token/)
    expect(() => store({ access: 'private', publicUrl: 'https://x.example' })).toThrow(/publicUrl/)
    expect(() => store({ cacheMaxAge: 10 })).toThrow(/cacheMaxAge/)
    expect(() => store({ prefix: '/abs' })).toThrow(/prefix/)
    expect(() => store({ staging: false, prefix: 'incoming' })).toThrow(/incoming/)
    expect(() =>
      store({ access: 'private', token: privateToken, staging: true, prefix: 'staging/' }),
    ).toThrow(/apart/)
    expect(() => store({ extensions: ['php'] })).toThrow(/pages or scripts/)
    expect(() => store({ extensions: ['svg'] })).toThrow(/allowSvg/)
  })

  it('finds the store id as @vercel/blob does, or asks for one', async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.BLOB_STORE_ID
    expect(() => store({ token: undefined })).toThrow(/which Blob store/)
    process.env.BLOB_STORE_ID = 'store_FromOidc'
    expect(await store({ token: undefined }).url('a.png')).toBe(
      'https://fromoidc.public.blob.vercel-storage.com/media/a.png',
    )
  })

  it('reports what Blob said to whoever runs the server, not to the caller', async () => {
    const blob = store({ token: 'vercel_blob_rw_PubStore_wrongsecret', publicUrl: 'https://m.example' })
    const error = await blob.get(fileOf('x').key).catch((caught) => caught)
    expect(error).toBeInstanceOf(VercelBlobError)
    expect(isVandraError(error)).toBe(false)
    expect(error.message).toMatch(/could not read media\//)
  })

  it('sends the Blob API version of the installed @vercel/blob', () => {
    const require = createRequire(import.meta.url)
    const dist = dirname(require.resolve('@vercel/blob'))
    const versions = readdirSync(dist)
      .filter((name) => name.endsWith('.js'))
      .flatMap((name) => [...readFileSync(join(dist, name), 'utf8').matchAll(/BLOB_API_VERSION = (\d+)/g)])
      .map((match) => match[1])
    expect(versions.length).toBeGreaterThan(0)
    expect(new Set(versions)).toEqual(new Set([BLOB_API_VERSION]))
  })
})

describe('with core', () => {
  const schema = defineSchema({
    types: [defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } })],
  })

  it('uploads directly, keeps the file private until publish, and serves it publicly', async () => {
    const blob = store()
    const core = createCore({ schema, store: memoryStore(), assets: blob, assetRoute: '/cms/v1/assets/' })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const file = fileOf('a large picture')
    const input = { filename: 'ada.png', size: file.body.byteLength, hash: file.hash }

    const { upload } = await call('assets.requestUpload', input)
    const sent = fake.upload(upload!.url, {
      method: upload!.method,
      headers: upload!.headers,
      body: file.body,
    })
    expect(sent.status).toBe(200)

    const done = await call('assets.completeUpload', { ...input, fields: { alt: 'Ada' } })
    const id = done.asset._id
    expect(done.url).toBe(`/cms/v1/assets/${id}`)
    expect(names('DraftStore')).toEqual([`staging/${file.key}`])

    await call('documents.create', {
      type: 'person',
      id: 'ada',
      document: { name: 'Ada', photo: { _ref: id } },
    })
    await call('documents.publish', { documents: [{ id: 'ada' }] })
    expect(names('PubStore')).toEqual([`media/${file.key}`])
    expect(names('DraftStore')).toEqual([])
    const [ada] = (await call('documents.query', { from: 'person', select: { photo: true } })).items as {
      photo: { url: string }
    }[]
    expect(ada!.photo.url).toBe(`https://pubstore.public.blob.vercel-storage.com/media/${file.key}`)
    expect(await call('assets.requestUpload', input)).toMatchObject({ existing: true, asset: { _id: id } })
  })

  it('refuses to complete an upload of other bytes or another size', async () => {
    const blob = store()
    const core = createCore({ schema, store: memoryStore(), assets: blob })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const file = fileOf('pretend')
    const input = { filename: 'a.png', size: file.body.byteLength, hash: file.hash }
    const { upload } = await call('assets.requestUpload', input)
    fake.upload(upload!.url, {
      method: 'PUT',
      headers: upload!.headers,
      body: new TextEncoder().encode('pretenD'),
    })
    await expect(call('assets.completeUpload', input)).rejects.toThrow(/SHA-256/)
    await blob.put(file.key, file.body, file.meta)
    await expect(call('assets.completeUpload', { ...input, size: input.size + 1 })).rejects.toThrow(/bytes/)
  })
})
