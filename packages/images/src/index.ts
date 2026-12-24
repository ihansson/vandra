/**
 * `@vandracms/images`: a server plugin that serves an asset resized, cropped
 * and re-encoded, at the address `@vandracms/client/image` writes
 * (`/plugins/images/<asset id>?t=<token>`), and fills `width`, `height` and
 * `lqip` for uploads made outside the Studio. sharp does the work; it is an
 * optional peer dependency, loaded on first use.
 */
import {
  IMAGE_SIGNING_PURPOSE,
  type ImageAddressOptions,
  type ImageFrame,
  resizeFrame,
  type VandraImageOptions,
  type VandraImageTransform,
  vandraImageTransform,
  vandraImageUrl,
} from '@vandracms/client/image'
import {
  type Actor,
  createSigner,
  definePlugin,
  type ErrorCode,
  isAnonymous,
  type PluginContext,
  type ServerPlugin,
  VandraError,
} from '@vandracms/core'
import { type ImageCache, memoryCache } from './cache.js'
import { CONTENT_TYPES, checkTransform, loadSharp, measure, runTransform, type Sharp } from './transform.js'

export { type CachedImage, diskCache, type ImageCache, memoryCache } from './cache.js'
export { IMAGE_FORMATS, type ImageFormat } from './transform.js'
export { IMAGE_SIGNING_PURPOSE }

export interface ImagesOptions {
  /**
   * The secret addresses are signed with, at least 32 characters, read from
   * the environment. A list rotates it: the first signs, every one is accepted.
   */
  secret: string | readonly string[]
  /** The largest width or height the route writes. Default 4096. */
  maxSize?: number
  /** The most pixels a source image may have; larger ones are refused. Default 50 million. */
  maxInputPixels?: number
  /** The largest source file read, in bytes. Default 25 MB, core's upload limit. */
  maxInputBytes?: number
  /** Quality when the address gives none, 1 to 100. Default 75. */
  quality?: number
  /** Where results are kept. Default `memoryCache()`; `diskCache({ dir })` keeps them across restarts. `false` keeps nothing. */
  cache?: ImageCache | false
  /** Fill `width`, `height` and `lqip` on uploads that do not give them. Default true. */
  measureUploads?: boolean
  /** For tests: sharp itself, instead of importing it. */
  sharp?: Sharp
}

const DEFAULTS = {
  maxSize: 4096,
  maxInputPixels: 50_000_000,
  maxInputBytes: 25 * 1024 * 1024,
  quality: 75,
}

function fail(status: number, code: ErrorCode, message: string, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  })
}

async function readAll(body: unknown, max: number): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer())
  const reader = (body as ReadableStream<Uint8Array>).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      throw new VandraError('validation', `The image is larger than ${max} bytes.`)
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** The plugin. Its route is `/plugins/images/<asset id>`. */
export function images(options: ImagesOptions): ServerPlugin {
  const signer = createSigner(options.secret, 'images: "secret"')
  const limits = { ...DEFAULTS, ...definedOnly(options) }
  const cache = options.cache === false ? undefined : (options.cache ?? memoryCache())
  const sharp = () => (options.sharp ? Promise.resolve(options.sharp) : loadSharp())

  async function serve(request: Request, context: PluginContext): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return fail(405, 'unsupported', 'Only GET and HEAD.', { Allow: 'GET, HEAD' })
    let id: string
    try {
      id = decodeURIComponent((context.rest ?? '').replace(/^\//, ''))
    } catch {
      id = '' // a malformed % sequence names no asset
    }
    if (!id || id.includes('/')) return fail(404, 'not_found', 'The address names no asset.')
    const token = new URL(request.url).searchParams.get('t')
    // Only signed addresses: an open resize route is a way to burn the server's CPU.
    if (!token)
      return fail(403, 'forbidden', 'The address is not signed. Make it with imageSigner on the server.')
    const signed = await signer.verify(IMAGE_SIGNING_PURPOSE, token)
    if (signed === undefined) return fail(403, 'forbidden', "The address's signature does not match.")
    const checked = checkTransform(signed, limits.maxSize)
    if (typeof checked === 'string') return fail(400, 'validation', checked)
    if (checked.id !== id) return fail(403, 'forbidden', 'The address was signed for another asset.')

    // The same access check as GET /v1/assets/:id: the published asset, or
    // the draft for a caller who may read drafts.
    const actor = await context.authenticate(request)
    const found = await findAsset(context, actor, id)
    if (!found) return fail(404, 'not_found', `There is no asset with the id "${id}".`)
    const { asset, stream, published } = found
    const mimeType = typeof asset.mimeType === 'string' ? asset.mimeType : ''
    if (!mimeType.startsWith('image/') || mimeType === 'image/svg+xml') {
      await stream.cancel().catch(() => {})
      return fail(
        415,
        'unsupported',
        'Only raster images are transformed. SVG and other files are served as they are.',
      )
    }

    const headers: Record<string, string> = {
      // The token names the file's content and the transform, so a published one never changes.
      'Cache-Control':
        published && isAnonymous(actor) ? 'public, max-age=31536000, immutable' : 'private, no-store',
      Vary: 'Authorization, Cookie',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    }
    const key = await digest(`${String(asset.hash ?? asset._id)}\n${JSON.stringify(checked)}`)
    const etag = `"${key.slice(0, 32)}"`
    headers.ETag = etag
    if (
      request.headers
        .get('if-none-match')
        ?.split(/\s*,\s*/)
        .includes(etag)
    ) {
      await stream.cancel().catch(() => {})
      return new Response(null, { status: 304, headers })
    }

    let image = await cache?.get(key)
    if (image) await stream.cancel().catch(() => {})
    else {
      let bytes: Uint8Array
      try {
        bytes = await readAll(stream, limits.maxInputBytes)
      } catch {
        return fail(413, 'validation', `The source file is larger than ${limits.maxInputBytes} bytes.`)
      }
      try {
        const out = await runTransform(await sharp(), bytes, checked, limits)
        image = { body: out.body, contentType: CONTENT_TYPES[out.format] }
      } catch (error) {
        if (error instanceof Error && /sharp, which is not installed/.test(error.message)) throw error
        return fail(
          422,
          'validation',
          'The image could not be read, or has more pixels than this server allows.',
        )
      }
      // A cache that cannot keep it does not cost the reader the image.
      await cache?.set(key, image).catch(() => {})
    }
    return new Response(request.method === 'HEAD' ? null : (image.body as Uint8Array<ArrayBuffer>), {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': image.contentType,
        'Content-Length': String(image.body.byteLength),
      },
    })
  }

  return definePlugin({
    name: 'images',
    routes: { '/plugins/images/*': serve },
    ...(options.measureUploads === false
      ? {}
      : {
          hooks: {
            name: 'images: measure uploads',
            operations: ['assets.upload'],
            async before({ input }) {
              const upload = input as {
                body?: unknown
                base64?: string
                mimeType?: string
                filename?: string
                fields?: Record<string, unknown>
              }
              const fields = upload.fields ?? {}
              if (fields.width !== undefined && fields.height !== undefined && fields.lqip !== undefined)
                return undefined
              const type = upload.mimeType ?? ''
              if (type === 'image/svg+xml' || /\.svg$/i.test(upload.filename ?? '')) return undefined
              if (type && !type.startsWith('image/')) return undefined
              if (!type && !/\.(jpe?g|png|webp|avif|gif|tiff?|heic|heif)$/i.test(upload.filename ?? ''))
                return undefined
              // A stream can be read once, so it is read here and handed on as bytes.
              let bytes: Uint8Array
              let next = upload
              if (upload.body !== undefined) {
                bytes = await readAll(upload.body, limits.maxInputBytes)
                next = { ...upload, body: bytes }
              } else if (typeof upload.base64 === 'string') {
                const data = upload.base64.replace(/^data:[^,]*,/, '')
                bytes = Uint8Array.from(Buffer.from(data, 'base64'))
              } else return undefined
              try {
                const measured = await measure(await sharp(), bytes, limits.maxInputPixels)
                // What the uploader gave wins.
                return { ...next, fields: { ...measured, ...fields } }
              } catch {
                // Not an image sharp can read: the upload goes ahead as it came.
                return next === upload ? undefined : next
              }
            },
          },
        }),
  })
}

function definedOnly(options: ImagesOptions) {
  const out: Partial<typeof DEFAULTS> = {}
  for (const key of Object.keys(DEFAULTS) as Array<keyof typeof DEFAULTS>)
    if (options[key] !== undefined) out[key] = options[key]
  return out
}

async function findAsset(context: PluginContext, actor: Actor, id: string) {
  const read = async (perspective: 'published' | 'draft') => {
    try {
      const found = await context.core.call('assets.get', { id, perspective, content: 'stream' }, { actor })
      return found.asset && found.stream
        ? { asset: found.asset as Record<string, unknown>, stream: found.stream }
        : null
    } catch (error) {
      if (error instanceof VandraError && (error.code === 'forbidden' || error.code === 'unauthenticated'))
        return null
      throw error
    }
  }
  const published = await read('published')
  if (published) return { ...published, published: true }
  if (!context.core.capabilities.drafts) return null
  const draft = await read('draft')
  return draft ? { ...draft, published: false } : null
}

/** Makes signed addresses on the server, with the plugin's secret. */
export interface ImageSigner {
  /** The token for one transform. */
  sign(transform: VandraImageTransform): Promise<string>
  /** The signed address of a frame: `vandraImageUrl` with the token. */
  url(frame: ImageFrame, options?: Omit<VandraImageOptions, 'token'>): Promise<string>
  /** A `srcset` of signed addresses, one per width. */
  srcSet(
    frame: ImageFrame,
    widths: readonly number[],
    options?: Omit<VandraImageOptions, 'token'>,
  ): Promise<string>
}

/**
 * Signed addresses for the route. Server-side code only: it holds the
 * secret. Give it the same `secret` as the plugin.
 */
export function imageSigner(options: { secret: string | readonly string[]; base?: string }): ImageSigner {
  const signer = createSigner(options.secret, 'imageSigner: "secret"')
  const sign = (transform: VandraImageTransform) => signer.sign(IMAGE_SIGNING_PURPOSE, transform)
  const url = async (frame: ImageFrame, opts: Omit<VandraImageOptions, 'token'> = {}) => {
    const all: VandraImageOptions = { ...(options.base !== undefined ? { base: options.base } : {}), ...opts }
    return vandraImageUrl(frame, {
      ...all,
      token: await sign(vandraImageTransform(frame, all as ImageAddressOptions)),
    })
  }
  return {
    sign,
    url,
    async srcSet(frame, widths, opts) {
      const parts = await Promise.all(
        widths.map(async (w) => `${await url(resizeFrame(frame, w), opts)} ${Math.round(w)}w`),
      )
      return parts.join(', ')
    },
  }
}
