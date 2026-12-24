/** The transform route: the address check, the caps, each fit with crop and focus, the cache, and access. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsAssets } from '@vandracms/assets-fs'
import { imageFrame, vandraImageTransform, vandraImageUrl } from '@vandracms/client/image'
import {
  type Actor,
  createHost,
  createSigner,
  definePlugin,
  defineSchema,
  defineType,
  f,
} from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  diskCache,
  IMAGE_SIGNING_PURPOSE,
  type ImageCache,
  imageSigner,
  images,
  memoryCache,
} from '../src/index.js'

const SECRET = 'an-images-secret-of-at-least-32-characters'
const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

const schema = defineSchema({
  types: [defineType({ name: 'page', fields: { title: f.string().required(), image: f.asset() } })],
})

/** 400 by 200: the left half red, the right half blue. */
async function photo(format: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
  const half = (r: number, b: number) =>
    sharp({ create: { width: 200, height: 200, channels: 3, background: { r, g: 0, b } } })
      .png()
      .toBuffer()
  return sharp({ create: { width: 400, height: 200, channels: 3, background: '#000' } })
    .composite([
      { input: await half(255, 0), left: 0, top: 0 },
      { input: await half(0, 255), left: 200, top: 0 },
    ])
    .toFormat(format)
    .toBuffer()
}

const auth = definePlugin({
  name: 'test-auth',
  auth: {
    authenticate: (request) => (request.headers.get('authorization') === 'Bearer editor' ? editor : null),
  },
})

async function setup(
  options: { cache?: ImageCache | false; maxSize?: number; maxInputPixels?: number; publish?: boolean } = {},
) {
  const host = createHost(
    {
      schema,
      store: memoryStore({ capabilities: { drafts: true } }),
      assets: fsAssets({
        dir: mkdtempSync(join(tmpdir(), 'vandra-images-')),
        baseUrl: '/media',
        allowSvg: true,
      }),
      plugins: [
        auth,
        images({
          secret: SECRET,
          ...(options.cache !== undefined ? { cache: options.cache } : {}),
          ...(options.maxSize ? { maxSize: options.maxSize } : {}),
          ...(options.maxInputPixels ? { maxInputPixels: options.maxInputPixels } : {}),
        }),
      ],
    },
    { mode: 'hosted' },
  )
  const handler = createHandler(host)
  const call = (name: string, input: unknown) =>
    host.core.call(name, input, { actor: editor }) as Promise<any>
  const up = await call('assets.upload', { filename: 'photo.png', body: await photo() })
  const id = up.asset._id as string
  if (options.publish !== false) {
    await call('documents.create', {
      type: 'page',
      id: 'home',
      document: { title: 'Home', image: { _ref: id } },
    })
    await call('documents.publish', { documents: [{ id: 'home' }] })
  }
  const signer = imageSigner({ secret: SECRET })
  const get = (url: string, headers: Record<string, string> = {}) =>
    handler(new Request(new URL(url, 'http://cms.test'), { headers }))
  return { host, call, id, signer, get, up, handler }
}

const colour = async (body: ArrayBuffer, x: number, y: number) => {
  const { data, info } = await sharp(Buffer.from(body)).raw().toBuffer({ resolveWithObject: true })
  const at = (y * info.width + x) * info.channels
  return { r: data[at]!, b: data[at + 2]!, width: info.width, height: info.height }
}

describe('uploads', () => {
  it('fills width, height and lqip for an upload that gives none', async () => {
    const { up } = await setup({ publish: false })
    expect(up.asset).toMatchObject({ width: 400, height: 200 })
    expect(up.asset.lqip).toMatch(/^data:image\/webp;base64,/)
  })
})

describe('the route', () => {
  it('serves a signed cover frame: crop and focus applied, at the size asked', async () => {
    const { id, signer, get } = await setup()
    // The right half, then a square around the focus point at x 0.9: all blue.
    const frame = imageFrame(
      {
        url: '',
        _ref: id,
        width: 400,
        height: 200,
        crop: { left: 0.5, right: 0, top: 0, bottom: 0 },
        hotspot: { x: 0.9, y: 0.5 },
      },
      { width: 50, height: 50 },
    )
    const response = await get(await signer.url(frame))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const pixel = await colour(await response.arrayBuffer(), 25, 25)
    expect(pixel).toMatchObject({ width: 50, height: 50, r: 0, b: 255 })
  })

  it('serves a contain frame of the whole crop, in the format asked', async () => {
    const { id, signer, get } = await setup()
    const frame = imageFrame(
      { url: '', _ref: id, width: 400, height: 200, crop: { left: 0, right: 0.5, top: 0, bottom: 0 } },
      { width: 100, height: 40, fit: 'contain' },
    )
    const response = await get(await signer.url(frame, { format: 'webp', quality: 60 }))
    expect(response.headers.get('content-type')).toBe('image/webp')
    const pixel = await colour(await response.arrayBuffer(), 20, 20)
    expect(pixel).toMatchObject({ width: 40, height: 40 })
    expect(pixel.r).toBeGreaterThan(200)
  })

  it('refuses an address that is not signed, signed with another secret, or for another asset', async () => {
    const { id, get } = await setup()
    const frame = imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 10 })
    expect((await get(vandraImageUrl(frame))).status).toBe(403)
    const other = imageSigner({ secret: 'another-secret-of-at-least-32-characters' })
    expect((await get(await other.url(frame))).status).toBe(403)
    const token = await createSigner(SECRET, 's').sign(IMAGE_SIGNING_PURPOSE, vandraImageTransform(frame))
    expect((await get(`/plugins/images/someone-else?t=${encodeURIComponent(token)}`)).status).toBe(403)
    // Signed for another purpose.
    const wrong = await createSigner(SECRET, 's').sign('vandra.other', vandraImageTransform(frame))
    expect((await get(`/plugins/images/${id}?t=${encodeURIComponent(wrong)}`)).status).toBe(403)
  })

  it('caps the output size and the source pixels', async () => {
    const small = await setup({ maxSize: 100 })
    const big = imageFrame({ url: '', _ref: small.id, width: 400, height: 200 }, { width: 200 })
    const refused = await small.get(await small.signer.url(big))
    expect(refused.status).toBe(400)
    const few = await setup({ maxInputPixels: 1000 })
    const frame = imageFrame({ url: '', _ref: few.id, width: 400, height: 200 }, { width: 20 })
    expect((await few.get(await few.signer.url(frame))).status).toBe(422)
  })

  it('answers only with the frozen error codes, and 404 for a malformed address', async () => {
    const { id, signer, get, handler } = await setup({ maxInputPixels: 1000 })
    const post = await handler(
      new Request(`http://cms.test/plugins/images/${id}`, {
        method: 'POST',
        headers: { origin: 'http://cms.test' },
      }),
    )
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
    expect((await post.json()).error.code).toBe('unsupported')
    const frame = imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 20 })
    const tooMany = await get(await signer.url(frame))
    expect(tooMany.status).toBe(422)
    expect((await tooMany.json()).error.code).toBe('validation')
    const malformed = await get('/plugins/images/%E0%A4%A?t=x')
    expect(malformed.status).toBe(404)
  })

  it('never transforms an SVG', async () => {
    const { call, signer, get } = await setup()
    const svg = await call('assets.upload', {
      filename: 'logo.svg',
      body: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'),
    })
    const frame = imageFrame({ url: '', _ref: svg.asset._id }, { width: 10 })
    expect((await get(await signer.url(frame), { authorization: 'Bearer editor' })).status).toBe(415)
  })

  it('serves an unpublished asset only to who may read drafts, never to be cached in public', async () => {
    const { id, signer, get } = await setup({ publish: false })
    const url = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 20 }))
    expect((await get(url)).status).toBe(404)
    const allowed = await get(url, { authorization: 'Bearer editor' })
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('cache-control')).toBe('private, no-store')
  })

  it('answers from the cache, and 304 for the same ETag', async () => {
    const seen: string[] = []
    const inner = memoryCache()
    const cache: ImageCache = {
      get: async (key) => {
        const hit = await inner.get(key)
        seen.push(hit ? 'hit' : 'miss')
        return hit
      },
      set: (key, image) => inner.set(key, image),
    }
    const { id, signer, get } = await setup({ cache })
    const url = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 30 }))
    const first = await get(url)
    const second = await get(url)
    expect(seen).toEqual(['miss', 'hit'])
    expect(Buffer.from(await second.arrayBuffer())).toEqual(Buffer.from(await first.arrayBuffer()))
    const etag = first.headers.get('etag')!
    expect((await get(url, { 'if-none-match': etag })).status).toBe(304)
  })

  it('keeps results on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vandra-images-cache-'))
    const { id, signer, get } = await setup({ cache: diskCache({ dir }) })
    const url = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 30 }))
    expect((await get(url)).status).toBe(200)
    const again = diskCache({ dir })
    const { readdir } = await import('node:fs/promises')
    const [file] = await readdir(dir)
    expect(file).toMatch(/^[a-f0-9]{64}\.png$/)
    expect(await again.get(file!.replace('.png', ''))).toMatchObject({ contentType: 'image/png' })
  })

  it('makes its folder again when it was deleted while running, and serves the image even when the cache fails', async () => {
    const { rm, readdir, writeFile: write } = await import('node:fs/promises')
    const dir = mkdtempSync(join(tmpdir(), 'vandra-images-cache-'))
    const { id, signer, get } = await setup({ cache: diskCache({ dir }) })
    const first = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 30 }))
    expect((await get(first)).status).toBe(200)
    await rm(dir, { recursive: true })
    const second = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 31 }))
    expect((await get(second)).status).toBe(200)
    expect(await readdir(dir)).toHaveLength(1)

    // A file where the folder should be: the cache cannot write, the image still comes.
    await rm(dir, { recursive: true })
    await write(dir, 'not a folder')
    const third = await signer.url(imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 32 }))
    expect((await get(third)).status).toBe(200)
  })

  it('makes a srcset of signed addresses', async () => {
    const { id, signer, get } = await setup()
    const set = await signer.srcSet(
      imageFrame({ url: '', _ref: id, width: 400, height: 200 }, { width: 40 }),
      [40, 80],
    )
    const [one, two] = set.split(', ').map((part) => part.split(' '))
    expect(one![1]).toBe('40w')
    expect(two![1]).toBe('80w')
    const response = await get(two![0]!)
    expect((await colour(await response.arrayBuffer(), 0, 0)).width).toBe(80)
  })
})
