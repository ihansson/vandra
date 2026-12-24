import { createHash } from 'node:crypto'
import { type Actor, createCore, defineSchema, defineType, f, isVandraError } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type S3AssetsOptions, S3Error, s3Assets } from '../src/index.js'
import { type FakeS3, startFakeS3 } from './fake-s3.js'

const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }
const KEY = `${'ab'.repeat(32)}.png`

let fake: FakeS3
beforeAll(async () => {
  fake = await startFakeS3()
})
afterAll(() => fake.close())
beforeEach(() => {
  fake.objects.clear()
  fake.log.length = 0
  fake.pageSize = 1000
})

function store(options: Partial<S3AssetsOptions> = {}) {
  return s3Assets({
    bucket: 'site',
    endpoint: fake.endpoint,
    region: fake.region,
    credentials: fake.credentials,
    ...options,
  } as S3AssetsOptions)
}

function fileOf(text: string, filename = 'photo.png') {
  const body = new TextEncoder().encode(text)
  const hex = createHash('sha256').update(body).digest('hex')
  return {
    body,
    hash: `sha256:${hex}`,
    key: `${hex}.png`,
    meta: { mimeType: 'image/png', size: body.byteLength, filename, hash: `sha256:${hex}` },
  }
}

const names = () => [...fake.objects.keys()].sort()

describe('signed uploads', () => {
  it('accepts exactly the announced file, into staging', async () => {
    const s3 = store()
    const file = fileOf('pretend png')
    const upload = await s3.signedUploadUrl!(file.key, file.meta)
    expect(upload.method).toBe('PUT')
    expect(upload.headers).toEqual({
      'content-type': 'image/png',
      'x-amz-checksum-sha256': createHash('sha256').update(file.body).digest('base64'),
      'cache-control': 'public, max-age=31536000, immutable',
    })
    expect(Date.parse(upload.expiresAt!) - Date.now()).toBeGreaterThan(890_000)
    expect(new URL(upload.url).searchParams.get('X-Amz-SignedHeaders')).toBe(
      'cache-control;content-length;content-type;host;x-amz-checksum-sha256',
    )

    const response = await fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: file.body,
    })
    expect(response.status).toBe(200)
    expect(names()).toEqual([`site/staging/${file.key}`])
    expect(fake.objects.get(`site/staging/${file.key}`)).toMatchObject({ contentType: 'image/png' })
    expect(await s3.stat!(file.key)).toEqual({ size: file.body.byteLength })
  })

  it('refuses other content, another length, other headers or no headers', async () => {
    const s3 = store()
    const file = fileOf('pretend png')
    const upload = await s3.signedUploadUrl!(file.key, file.meta)
    const send = (body: Uint8Array<ArrayBuffer>, headers = upload.headers) =>
      fetch(upload.url, { method: 'PUT', headers, body }).then(
        async (r) => [r.status, await r.text()] as const,
      )

    const sameLength = new TextEncoder().encode('pretend pnG')
    expect(await send(sameLength)).toEqual([400, expect.stringContaining('BadDigest')])
    expect(await send(new TextEncoder().encode('pretend png!'))).toEqual([
      403,
      expect.stringContaining('SignatureDoesNotMatch'),
    ])
    expect(await send(file.body, { ...upload.headers, 'content-type': 'text/html' })).toEqual([
      403,
      expect.stringContaining('SignatureDoesNotMatch'),
    ])
    expect(await send(file.body, {})).toEqual([403, expect.stringContaining('is missing')])
    expect(names()).toEqual([])
  })

  it('stops working when it expires', async () => {
    const s3 = store({ uploadExpiresIn: 1 })
    const file = fileOf('late')
    const upload = await s3.signedUploadUrl!(file.key, file.meta)
    await new Promise((resolve) => setTimeout(resolve, 2100))
    const response = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: file.body })
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('expired')
  })

  it('needs the hash and refuses kinds a browser would run', async () => {
    const s3 = store()
    const file = fileOf('x')
    await expect(s3.signedUploadUrl!(file.key, { ...file.meta, hash: undefined })).rejects.toThrow(/SHA-256/)
    await expect(s3.signedUploadUrl!(`${'ab'.repeat(32)}.html`, file.meta)).rejects.toThrow(
      /pages or scripts/,
    )
    await expect(s3.signedUploadUrl!('../escape.png', file.meta)).rejects.toThrow(/not a valid asset key/)
    // A safe extension with a content type a browser would render is stored as bytes.
    const upload = await s3.signedUploadUrl!(file.key, { ...file.meta, mimeType: 'text/html' })
    expect(upload.headers['content-type']).toBe('application/octet-stream')
  })
})

describe('reads', () => {
  it('signs read URLs for a private bucket', async () => {
    const s3 = store()
    expect(s3.capabilities).toEqual({ signedUpload: true, signedRead: true, staging: true })
    const file = fileOf('hello')
    await s3.put(file.key, file.body, file.meta)
    await s3.publish!(file.key)
    const url = await s3.url(file.key, { expiresIn: 60 })
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('60')
    expect(await (await fetch(url)).text()).toBe('hello')
    const tampered = new URL(url)
    tampered.pathname = tampered.pathname.replace('.png', '.jpg')
    expect((await fetch(tampered)).status).toBe(403)
    expect(new URL(await s3.url(file.key)).searchParams.get('X-Amz-Expires')).toBe('3600')
  })

  it('gives plain public URLs with publicUrl', async () => {
    const s3 = store({ publicUrl: 'https://media.example.com/' })
    expect(s3.capabilities).toEqual({ signedUpload: true, staging: true })
    expect(await s3.url(KEY)).toBe(`https://media.example.com/media/${KEY}`)
  })

  it('stores the content type and cache header, and refuses active content types', async () => {
    const s3 = store({ cacheControl: 'no-cache' })
    const file = fileOf('x')
    await s3.put(file.key, file.body, { ...file.meta, mimeType: 'image/svg+xml' })
    expect(fake.objects.get(`site/staging/${file.key}`)).toMatchObject({
      contentType: 'application/octet-stream',
      cacheControl: 'no-cache',
    })
  })
})

describe('staging', () => {
  it('moves files between the prefixes and lists keys once', async () => {
    const s3 = store({ prefix: '', stagingPrefix: 'staging' })
    const a = fileOf('a')
    const b = fileOf('b')
    await s3.put(a.key, a.body, a.meta)
    await s3.put(b.key, b.body, b.meta)
    expect(names()).toEqual([`site/staging/${a.key}`, `site/staging/${b.key}`].sort())
    expect(await s3.isPublished!(a.key)).toBe(false)
    await s3.publish!(a.key)
    expect(await s3.isPublished!(a.key)).toBe(true)
    expect(names()).toEqual([`site/${a.key}`, `site/staging/${b.key}`].sort())
    fake.pageSize = 1
    const keys: string[] = []
    for await (const key of s3.keys!()) keys.push(key)
    expect(keys.sort()).toEqual([a.key, b.key].sort())
    await s3.unpublish!(a.key)
    expect(names()).toEqual([`site/staging/${a.key}`, `site/staging/${b.key}`].sort())
    await expect(s3.publish!(KEY)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('keeps unpublished files in a staging bucket', async () => {
    const s3 = store({ stagingBucket: 'private' })
    const a = fileOf('a')
    await s3.put(a.key, a.body, a.meta)
    expect(names()).toEqual([`private/staging/${a.key}`])
    await s3.publish!(a.key)
    expect(names()).toEqual([`site/media/${a.key}`])
  })

  it('puts straight into the published prefix without staging', async () => {
    const s3 = store({ staging: false })
    expect(s3.capabilities).toEqual({ signedUpload: true, signedRead: true })
    expect(s3.publish).toBeUndefined()
    const a = fileOf('a')
    await s3.put(a.key, a.body, a.meta)
    expect(names()).toEqual([`site/media/${a.key}`])
  })
})

describe('options and errors', () => {
  it('checks its options', () => {
    expect(() => store({ bucket: '' })).toThrow(/needs a `bucket`/)
    expect(() => store({ credentials: { accessKeyId: '', secretAccessKey: '' } })).toThrow(/credentials/)
    expect(() => store({ prefix: 'same/', stagingPrefix: 'same' })).toThrow(/apart from the published/)
    expect(() => store({ staging: false, stagingPrefix: 'x/' })).toThrow(/need `staging` on/)
    expect(() => store({ uploadExpiresIn: 700_000 })).toThrow(/604800/)
    expect(() => store({ prefix: '/abs' })).toThrow(/relative key prefix/)
    expect(() => store({ endpoint: 'ftp://x' })).toThrow(/http or https/)
    expect(() => store({ extensions: ['html'] })).toThrow(/pages or scripts/)
  })

  it('asks a credentials function before every signature', async () => {
    let asked = 0
    let good = true
    const s3 = store({
      credentials: async () => {
        asked++
        return good ? fake.credentials : { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'expired' }
      },
    })
    // Nothing is asked when the store is made, so a provider that needs the network does not run at start.
    expect(asked).toBe(0)
    expect(await s3.get(KEY)).toBeNull()
    expect(asked).toBeGreaterThan(0)
    good = false
    await expect(s3.get(KEY)).rejects.toMatchObject({ name: 'S3Error', status: 403 })
    good = true
    expect(await s3.get(KEY)).toBeNull()
    await expect(
      store({ credentials: () => ({ accessKeyId: '', secretAccessKey: '' }) }).get(KEY),
    ).rejects.toThrow(/credentials/)
  })

  it('reports what S3 said to whoever runs the server, not to the caller', async () => {
    const s3 = store({ credentials: { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'wrong' } })
    const refused = await s3.get(KEY).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(S3Error)
    expect(refused).toMatchObject({
      message: expect.stringContaining('SignatureDoesNotMatch'),
      status: 403,
      s3Code: 'SignatureDoesNotMatch',
      requestId: 'fake-request',
    })
    // Not an error with a code, so a server answers "internal" and logs the rest.
    expect(isVandraError(refused)).toBe(false)
    await expect(store({ bucket: 'nope' }).get(KEY)).rejects.toMatchObject({
      name: 'S3Error',
      message: expect.stringContaining('NoSuchBucket'),
    })
  })

  it('addresses Amazon S3 by host name, and other services by path', async () => {
    const seen: string[] = []
    const fetch = (async (url: URL) => {
      seen.push(String(url))
      return new Response(null, { status: 404 })
    }) as unknown as typeof globalThis.fetch
    const creds = fake.credentials
    await s3Assets({ bucket: 'b', region: 'eu-west-1', credentials: creds, fetch }).stat!(KEY)
    await s3Assets({
      bucket: 'b',
      endpoint: 'https://acc.r2.cloudflarestorage.com',
      region: 'auto',
      credentials: creds,
      fetch,
    }).stat!(KEY)
    expect(seen).toEqual([
      `https://b.s3.eu-west-1.amazonaws.com/media/${KEY}`,
      `https://b.s3.eu-west-1.amazonaws.com/staging/${KEY}`,
      `https://acc.r2.cloudflarestorage.com/b/media/${KEY}`,
      `https://acc.r2.cloudflarestorage.com/b/staging/${KEY}`,
    ])
  })
})

describe('with core', () => {
  const schema = defineSchema({
    types: [defineType({ name: 'person', fields: { name: f.string().required(), photo: f.asset() } })],
  })

  it('uploads directly, keeps the file private until publish, and serves it signed', async () => {
    const s3 = store()
    const core = createCore({ schema, store: memoryStore(), assets: s3, assetRoute: '/cms/v1/assets/' })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const file = fileOf('a large picture')
    const input = { filename: 'ada.png', size: file.body.byteLength, hash: file.hash }

    const requested = await call('assets.requestUpload', input)
    expect(requested.existing).toBe(false)
    const { upload } = requested
    const sent = await fetch(upload!.url, {
      method: upload!.method,
      headers: upload!.headers,
      body: file.body,
    })
    expect(sent.status).toBe(200)

    const done = await call('assets.completeUpload', { ...input, fields: { alt: 'Ada' } })
    const id = done.asset._id
    expect(done.url).toBe(`/cms/v1/assets/${id}`)
    expect(names()).toEqual([`site/staging/${file.key}`])

    await call('documents.create', {
      type: 'person',
      id: 'ada',
      document: { name: 'Ada', photo: { _ref: id } },
    })
    await call('documents.publish', { documents: [{ id: 'ada' }] })
    expect(names()).toEqual([`site/media/${file.key}`])
    const [ada] = (await call('documents.query', { from: 'person', select: { photo: true } })).items as {
      photo: { url: string }
    }[]
    expect(await (await fetch(ada!.photo.url)).text()).toBe('a large picture')

    // Asked again for the same file, nothing needs uploading.
    expect(await call('assets.requestUpload', input)).toMatchObject({ existing: true, asset: { _id: id } })
  })

  it('refuses to complete an upload of another size', async () => {
    const s3 = store()
    const core = createCore({ schema, store: memoryStore(), assets: s3 })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const file = fileOf('pretend')
    await s3.put(file.key, file.body, file.meta)
    await expect(
      call('assets.completeUpload', { filename: 'a.png', size: file.body.byteLength + 1, hash: file.hash }),
    ).rejects.toThrow(/bytes/)
  })

  it('uploads through the server path with put', async () => {
    const s3 = store({ publicUrl: 'https://media.example.com' })
    const core = createCore({ schema, store: memoryStore(), assets: s3 })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const body = new TextEncoder().encode('small')
    const uploaded = await call('assets.upload', { filename: 'small.png', body })
    const key = `${String(uploaded.asset.hash).slice('sha256:'.length)}.png`
    expect(names()).toEqual([`site/staging/${key}`])
    const { stream } = await call('assets.get', {
      id: uploaded.asset._id,
      content: 'stream',
      perspective: 'draft',
    })
    expect(await new Response(stream).text()).toBe('small')
  })
})
