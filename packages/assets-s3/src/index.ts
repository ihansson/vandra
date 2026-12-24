/**
 * `@vandracms/assets-s3` (spec section 06): an asset store that keeps files in
 * an S3-compatible bucket, such as Amazon S3, Cloudflare R2 or MinIO.
 *
 * ```ts
 * import { s3Assets } from '@vandracms/assets-s3'
 * export default defineConfig({
 *   assets: s3Assets({ bucket: 'my-site', region: 'eu-west-1', publicUrl: 'https://media.example.com' }),
 * })
 * ```
 *
 * Browsers upload straight to the bucket with a presigned PUT that accepts
 * only the announced size and SHA-256 (capability `signedUpload`). Without a
 * `publicUrl`, `url` returns presigned, expiring GET URLs (`signedRead`). New
 * uploads are kept under a private staging prefix, or a separate staging
 * bucket, and copied to the published prefix when the first document that
 * uses them is published (`staging`).
 */
import { type AssetMeta, type AssetStore, type SignedUpload, VandraError } from '@vandracms/core'
import {
  type Credentials,
  presign,
  type SigningScope,
  sha256Hex,
  signHeaders,
  UNSIGNED_PAYLOAD,
} from './sigv4.js'

export { type Credentials, presign, type SigningScope, signHeaders } from './sigv4.js'

export interface S3AssetsOptions {
  /** The bucket published files are kept in. */
  bucket: string
  /** The region to sign for. Default `AWS_REGION`, then `us-east-1`. R2 takes `auto`. */
  region?: string
  /**
   * The service's address, for anything but Amazon S3, such as
   * `https://<account>.r2.cloudflarestorage.com` or `http://localhost:9000`.
   * Default `https://s3.<region>.amazonaws.com`.
   */
  endpoint?: string
  /**
   * Put the bucket in the path (`endpoint/bucket/key`) rather than the host
   * name (`bucket.endpoint/key`). Default: true when `endpoint` is set, since
   * most S3-compatible services want it, false for Amazon S3.
   */
  pathStyle?: boolean
  /**
   * Default `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`.
   * A function is asked before every signature, so short-lived credentials
   * from a role or your own provider can be refreshed: cache them in it.
   */
  credentials?: Credentials | (() => Credentials | Promise<Credentials>)
  /** Prepended to every published key, such as `media/`. Default `media/`. Use `''` for none. */
  prefix?: string
  /**
   * Where files are served from publicly: the address of the bucket's root,
   * such as a CDN or an R2 custom domain. `url` is this plus `prefix` plus
   * the key. Leave out for a private bucket: `url` then returns presigned GET
   * URLs (capability `signedRead`).
   */
  publicUrl?: string
  /**
   * Keep new uploads private until a document that uses them is published.
   * Default true. Turn it off only when every file in the bucket may be public
   * from the moment it is uploaded.
   */
  staging?: boolean
  /** The bucket unpublished uploads wait in. Default: `bucket`. Set it when the main bucket is public as a whole, as an R2 public bucket is. */
  stagingBucket?: string
  /** Prepended to every unpublished key. Default `staging/`. */
  stagingPrefix?: string
  /** Seconds a direct-upload URL works for. Default 900 (15 minutes). */
  uploadExpiresIn?: number
  /** Seconds a signed read URL works for when `url` is not given `expiresIn`. Default 3600. */
  readExpiresIn?: number
  /** The `Cache-Control` stored with each file. Default one year, immutable, since a key is its content's hash. Use `''` for none. */
  cacheControl?: string
  /** Accept SVG files. Default false: an SVG can carry script. */
  allowSvg?: boolean
  /** More file extensions to accept, beside `DEFAULT_EXTENSIONS`, without the dot. */
  extensions?: readonly string[]
  /** The fetch to send requests with. Default the global one. */
  fetch?: typeof globalThis.fetch
  /**
   * How long one request to S3 may take, in milliseconds. Default 30 000. A
   * streamed upload has no limit, since its length is the file's.
   */
  timeoutMs?: number
}

/**
 * A request to S3 that failed or that S3 refused. It is deliberately not a
 * `VandraError`: the server answers it as an internal error and logs it, so
 * the bucket, the key and S3's own words reach whoever runs the server and
 * not whoever called the API. A refusal by S3 is a fault in the server's
 * configuration, never the caller's lack of permission.
 */
export class S3Error extends Error {
  override readonly name = 'S3Error'
  /** The HTTP status S3 answered with, when it answered. */
  readonly status: number | undefined
  /** S3's error code, such as `AccessDenied`. */
  readonly s3Code: string | undefined
  readonly requestId: string | undefined
  constructor(message: string, detail: { status?: number; s3Code?: string; requestId?: string } = {}) {
    super(message)
    this.status = detail.status
    this.s3Code = detail.s3Code
    this.requestId = detail.requestId
  }
}

export interface S3AssetStore extends AssetStore {
  readonly bucket: string
  readonly prefix: string
  readonly stagingBucket: string | undefined
  readonly stagingPrefix: string | undefined
  /** A presigned GET for any key in the bucket, published or not. */
  signedGetUrl(key: string, expiresIn?: number): Promise<string>
}

/** A key is one file name: letters, digits, `.`, `_` and `-`, never a path. */
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/

/** The kinds of file accepted by default, as `@vandracms/assets-fs` accepts them. */
export const DEFAULT_EXTENSIONS: readonly string[] = Object.freeze([
  // Images
  'avif',
  'bmp',
  'gif',
  'heic',
  'heif',
  'ico',
  'jpeg',
  'jpg',
  'png',
  'tif',
  'tiff',
  'webp',
  // Video
  'm4v',
  'mov',
  'mp4',
  'ogv',
  'webm',
  // Audio
  'aac',
  'flac',
  'm4a',
  'mp3',
  'oga',
  'ogg',
  'opus',
  'wav',
  // Documents
  'csv',
  'doc',
  'docx',
  'key',
  'md',
  'numbers',
  'odp',
  'ods',
  'odt',
  'pages',
  'pdf',
  'ppt',
  'pptx',
  'rtf',
  'txt',
  'xls',
  'xlsx',
  'zip',
  // Fonts
  'otf',
  'ttf',
  'woff',
  'woff2',
])

/** Extensions a browser would run or render as a page. These can never be added. */
const NEVER = new Set([
  'asp',
  'aspx',
  'cgi',
  'cjs',
  'htm',
  'html',
  'js',
  'jsp',
  'mjs',
  'php',
  'phtml',
  'pl',
  'py',
  'sh',
  'shtml',
  'svgz',
  'xht',
  'xhtml',
  'xml',
  'xsl',
])

/**
 * Content types a bucket would serve as a page or a script. The bucket sends
 * the stored type back, so a `.png` key stored as `text/html` would render
 * as a page; such types are stored as `application/octet-stream` instead.
 */
function isActiveType(mimeType: string, allowSvg: boolean): boolean {
  const type = mimeType.split(';')[0]!.trim().toLowerCase()
  if (type === 'image/svg+xml') return !allowSvg
  return (
    type === 'text/html' ||
    type.includes('xml') ||
    type.includes('javascript') ||
    type.includes('ecmascript') ||
    type === 'text/xsl' ||
    type === 'application/x-httpd-php' ||
    type === 'multipart/x-mixed-replace'
  )
}

const MAX_EXPIRES = 604_800

function invalidOption(message: string): never {
  throw new VandraError('invalid_schema', message)
}

function checkKey(key: string): void {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key) || key.includes('..'))
    throw new VandraError('validation', `"${key}" is not a valid asset key. A key is a single file name.`, {
      details: { key },
    })
}

function normalizePrefix(raw: string | undefined, fallback: string, option: string): string {
  const prefix = raw ?? fallback
  if (typeof prefix !== 'string' || prefix.startsWith('/') || prefix.includes('..') || /[\\?#]/.test(prefix))
    invalidOption(
      `s3Assets \`${option}\` must be a relative key prefix such as "media/", not ${JSON.stringify(raw)}.`,
    )
  return prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`
}

function checkExpires(value: number | undefined, fallback: number, option: string): number {
  const seconds = value ?? fallback
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_EXPIRES)
    invalidOption(`s3Assets \`${option}\` must be a whole number of seconds from 1 to ${MAX_EXPIRES}.`)
  return seconds
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&')
}

function xmlValue(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? decodeXml(match[1]!) : undefined
}

/** The hash core passes, `sha256:<hex>`, as the base64 S3's checksum header takes. */
function checksumOf(hash: string | undefined): string {
  const hex = hash?.replace(/^sha256:/, '')
  if (!hex || !/^[0-9a-f]{64}$/.test(hex))
    throw new VandraError(
      'validation',
      'A direct upload needs the file\'s SHA-256, as "sha256:" and 64 hex digits.',
      {
        path: ['hash'],
      },
    )
  return Buffer.from(hex, 'hex').toString('base64')
}

interface Location {
  bucket: string
  name: string
}

export function s3Assets(options: S3AssetsOptions): S3AssetStore {
  if (!options || typeof options.bucket !== 'string' || options.bucket === '')
    invalidOption('s3Assets needs a `bucket`.')
  const env = typeof process === 'undefined' ? {} : process.env
  const region = options.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? 'us-east-1'
  const checkCredentials = (credentials: Credentials): Credentials => {
    if (!credentials?.accessKeyId || !credentials.secretAccessKey)
      invalidOption(
        's3Assets needs credentials: pass `credentials`, or set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.',
      )
    return credentials
  }
  const provider = typeof options.credentials === 'function' ? options.credentials : undefined
  // Static credentials are checked now, so a store without them is refused at start.
  const fixed = provider
    ? undefined
    : checkCredentials(
        (options.credentials as Credentials | undefined) ?? {
          accessKeyId: env.AWS_ACCESS_KEY_ID ?? '',
          secretAccessKey: env.AWS_SECRET_ACCESS_KEY ?? '',
          sessionToken: env.AWS_SESSION_TOKEN || undefined,
        },
      )
  /** The credentials to sign with now: a provider is asked every time. */
  const signingScope = async (): Promise<SigningScope> => ({
    credentials: fixed ?? checkCredentials(await provider!()),
    region,
  })

  let endpoint: URL
  try {
    endpoint = new URL(options.endpoint ?? `https://s3.${region}.amazonaws.com`)
  } catch {
    invalidOption(`s3Assets \`endpoint\` ${JSON.stringify(options.endpoint)} is not a URL.`)
  }
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:')
    invalidOption('s3Assets `endpoint` must be an http or https address.')
  const pathStyle = options.pathStyle ?? options.endpoint !== undefined
  const fetcher = options.fetch ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 30_000

  const bucket = options.bucket
  const prefix = normalizePrefix(options.prefix, 'media/', 'prefix')
  const staging = options.staging ?? true
  const stagingBucket = staging ? (options.stagingBucket ?? bucket) : undefined
  const stagingPrefix = staging
    ? normalizePrefix(options.stagingPrefix, 'staging/', 'stagingPrefix')
    : undefined
  if (staging && stagingBucket === bucket && stagingPrefix === prefix)
    invalidOption(
      's3Assets needs a `stagingPrefix` or `stagingBucket` apart from the published files, or unpublished uploads are public.',
    )
  if (!staging && (options.stagingBucket !== undefined || options.stagingPrefix !== undefined))
    invalidOption('s3Assets `stagingBucket` and `stagingPrefix` need `staging` on.')
  const uploadExpiresIn = checkExpires(options.uploadExpiresIn, 900, 'uploadExpiresIn')
  const readExpiresIn = checkExpires(options.readExpiresIn, 3600, 'readExpiresIn')
  const cacheControl = options.cacheControl ?? 'public, max-age=31536000, immutable'
  const allowSvg = options.allowSvg ?? false
  const publicUrl = options.publicUrl?.replace(/\/+$/, '')
  if (publicUrl !== undefined) {
    try {
      new URL(publicUrl)
    } catch {
      if (!publicUrl.startsWith('/'))
        invalidOption(`s3Assets \`publicUrl\` ${JSON.stringify(options.publicUrl)} is not a URL.`)
    }
  }

  const allowed = new Set(DEFAULT_EXTENSIONS)
  for (const raw of options.extensions ?? []) {
    const ext = String(raw).replace(/^\./, '').toLowerCase()
    if (!/^[a-z0-9]{1,10}$/.test(ext)) invalidOption(`"${raw}" is not a file extension.`)
    if (NEVER.has(ext))
      invalidOption(`.${ext} files cannot be accepted, because a browser would run them as pages or scripts.`)
    if (ext === 'svg' && !allowSvg)
      invalidOption('To accept SVG files, set `allowSvg: true` rather than listing svg in `extensions`.')
    allowed.add(ext)
  }
  if (allowSvg) allowed.add('svg')

  function checkKind(key: string): void {
    checkKey(key)
    const ext = key.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase()
    if (ext === undefined || allowed.has(ext)) return
    const hint =
      ext === 'svg'
        ? ' SVG files can carry script, so they need `allowSvg: true` on the asset store.'
        : NEVER.has(ext)
          ? ' A browser would run them as pages or scripts.'
          : ' Add the extension to `extensions` on the asset store to accept it.'
    throw new VandraError('validation', `Files ending in .${ext} are not accepted.${hint}`, {
      details: { key, extension: ext },
    })
  }

  function contentType(meta: AssetMeta): string {
    const type = typeof meta?.mimeType === 'string' && meta.mimeType.trim() ? meta.mimeType.trim() : ''
    if (!type || isActiveType(type, allowSvg) || /[\r\n]/.test(type)) return 'application/octet-stream'
    return type
  }

  const published = (key: string): Location => {
    checkKey(key)
    return { bucket, name: prefix + key }
  }
  const staged = (key: string): Location | undefined => {
    checkKey(key)
    return stagingBucket === undefined ? undefined : { bucket: stagingBucket, name: stagingPrefix + key }
  }
  /** Where a new file goes: staging when it is on, else the published prefix. */
  const incoming = (key: string): Location => staged(key) ?? published(key)

  function urlOf(target: { bucket: string; name?: string }, query?: Record<string, string>): URL {
    const url = new URL(endpoint)
    const base = url.pathname.replace(/\/+$/, '')
    const name = target.name === undefined ? '' : target.name.split('/').map(encodeURIComponent).join('/')
    if (pathStyle) url.pathname = `${base}/${encodeURIComponent(target.bucket)}/${name}`
    else {
      url.hostname = `${target.bucket}.${url.hostname}`
      url.pathname = `${base}/${name}`
    }
    for (const [param, value] of Object.entries(query ?? {})) url.searchParams.set(param, value)
    return url
  }

  async function send(
    method: string,
    url: URL,
    init: {
      headers?: Record<string, string>
      body?: Uint8Array | ReadableStream<Uint8Array>
      payloadHash?: string
    } = {},
  ): Promise<Response> {
    const headers = signHeaders(await signingScope(), {
      method,
      url,
      headers: init.headers ?? {},
      payloadHash: init.payloadHash ?? (init.body === undefined ? undefined : UNSIGNED_PAYLOAD),
    })
    const request: RequestInit & { duplex?: 'half' } = { method, headers }
    if (init.body !== undefined) {
      request.body = init.body as BodyInit
      if (!(init.body instanceof Uint8Array)) request.duplex = 'half'
    }
    // A stream is as long as its file, so only requests of a known size are timed.
    if (init.body === undefined || init.body instanceof Uint8Array)
      request.signal = AbortSignal.timeout(timeoutMs)
    try {
      return await fetcher(url, request)
    } catch (error) {
      throw new S3Error(
        `The S3 request ${method} ${url.host}${url.pathname} failed: ${(error as Error).message}`,
      )
    }
  }

  async function failure(response: Response, what: string): Promise<S3Error> {
    const text = await response.text().catch(() => '')
    const code = xmlValue(text, 'Code')
    const message = xmlValue(text, 'Message')
    const status = response.status
    const requestId = response.headers.get('x-amz-request-id')
    return new S3Error(
      `S3 refused to ${what}: ${status}${code ? ` ${code}` : ''}${message ? `, ${message}` : ''}.`,
      { status, ...(code ? { s3Code: code } : {}), ...(requestId ? { requestId } : {}) },
    )
  }

  /** The size of an object, or null. */
  async function head(target: Location): Promise<number | null> {
    const response = await send('HEAD', urlOf(target))
    if (response.status === 404) return null
    if (!response.ok) throw await failure(response, `look up ${target.name}`)
    return Number(response.headers.get('content-length') ?? 0)
  }

  async function remove(target: Location): Promise<void> {
    const response = await send('DELETE', urlOf(target))
    if (!response.ok && response.status !== 404) throw await failure(response, `delete ${target.name}`)
    await response.body?.cancel().catch(() => {})
  }

  async function copy(from: Location, to: Location): Promise<void> {
    const response = await send('PUT', urlOf(to), {
      headers: {
        'x-amz-copy-source': `/${from.bucket}/${from.name.split('/').map(encodeURIComponent).join('/')}`,
        'x-amz-metadata-directive': 'COPY',
      },
    })
    // A copy can fail after S3 has sent 200, with the error in the body.
    const text = await response.text().catch(() => '')
    if (!response.ok || /<Error>/.test(text))
      throw await failure(
        new Response(text, { status: response.ok ? 500 : response.status, headers: response.headers }),
        `copy ${from.name} to ${to.name}`,
      )
  }

  async function* list(target: { bucket: string; prefix: string }): AsyncIterable<string> {
    let token: string | undefined
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix: target.prefix }
      if (token) query['continuation-token'] = token
      const response = await send('GET', urlOf({ bucket: target.bucket }, query))
      if (!response.ok) throw await failure(response, `list ${target.bucket}/${target.prefix}`)
      const xml = await response.text()
      for (const match of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) yield decodeXml(match[1]!)
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
        ? xmlValue(xml, 'NextContinuationToken')
        : undefined
    } while (token)
  }

  const store: S3AssetStore = {
    name: 's3',
    capabilities: {
      signedUpload: true,
      ...(publicUrl === undefined ? { signedRead: true } : {}),
      ...(staging ? { staging: true } : {}),
    },
    bucket,
    prefix,
    stagingBucket,
    stagingPrefix,

    async put(key, body, meta) {
      checkKind(key)
      const cancel = async () => {
        if (!(body instanceof Uint8Array)) await body.cancel().catch(() => {})
      }
      // Keys come from the content hash, so a file that is there already holds these bytes.
      const stagedAt = staged(key)
      if ((await head(published(key))) !== null || (stagedAt && (await head(stagedAt)) !== null))
        return cancel()
      const size = body instanceof Uint8Array ? body.byteLength : meta?.size
      if (!Number.isInteger(size) || (size as number) < 0) {
        await cancel()
        throw new VandraError('validation', 'Putting a stream into S3 needs its size in `meta.size`.', {
          path: ['size'],
        })
      }
      const headers: Record<string, string> = {
        'content-type': contentType(meta),
        'content-length': String(size),
      }
      if (cacheControl) headers['cache-control'] = cacheControl
      // A body in memory is hashed, so S3 checks it arrived intact.
      const payloadHash = body instanceof Uint8Array ? sha256Hex(body) : UNSIGNED_PAYLOAD
      const target = incoming(key)
      const response = await send('PUT', urlOf(target), { headers, body, payloadHash })
      if (!response.ok) throw await failure(response, `store ${target.name}`)
      await response.body?.cancel().catch(() => {})
    },

    async get(key) {
      const stagedAt = staged(key)
      for (const target of stagedAt ? [published(key), stagedAt] : [published(key)]) {
        const response = await send('GET', urlOf(target))
        if (response.status === 404) {
          // A HEAD cannot tell a missing bucket from a missing key, but a GET can.
          const text = await response.text().catch(() => '')
          if (xmlValue(text, 'Code') === 'NoSuchBucket')
            throw await failure(
              new Response(text, { status: 404, headers: response.headers }),
              `read ${target.name}`,
            )
          continue
        }
        if (!response.ok) throw await failure(response, `read ${target.name}`)
        return response.body ?? new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
      }
      return null
    },

    async stat(key) {
      const size = await head(published(key))
      if (size !== null) return { size }
      const stagedAt = staged(key)
      const stagedSize = stagedAt ? await head(stagedAt) : null
      return stagedSize === null ? null : { size: stagedSize }
    },

    async delete(key) {
      await remove(published(key))
      const stagedAt = staged(key)
      if (stagedAt) await remove(stagedAt)
    },

    async url(key, opts) {
      const target = published(key)
      if (publicUrl !== undefined)
        return `${publicUrl}/${target.name.split('/').map(encodeURIComponent).join('/')}`
      return store.signedGetUrl(key, opts?.expiresIn)
    },

    async signedGetUrl(key, expiresIn) {
      const seconds = Math.min(Math.max(Math.floor(expiresIn ?? readExpiresIn), 1), MAX_EXPIRES)
      return presign(await signingScope(), {
        method: 'GET',
        url: urlOf(published(key)),
        expiresIn: seconds,
      }).toString()
    },

    async signedUploadUrl(key, meta): Promise<SignedUpload> {
      checkKind(key)
      if (!Number.isInteger(meta?.size) || meta.size < 0)
        throw new VandraError('validation', 'A direct upload needs the file size.', { path: ['size'] })
      // Signed, so S3 refuses a request whose body differs in length or hash, or whose headers differ.
      const headers: Record<string, string> = {
        'content-type': contentType(meta),
        'x-amz-checksum-sha256': checksumOf(meta.hash),
      }
      if (cacheControl) headers['cache-control'] = cacheControl
      const date = new Date()
      const url = presign(await signingScope(), {
        method: 'PUT',
        url: urlOf(incoming(key)),
        headers: { ...headers, 'content-length': String(meta.size) },
        expiresIn: uploadExpiresIn,
        date,
      })
      return {
        url: url.toString(),
        method: 'PUT',
        // Content-Length is signed too; the browser sets it from the body, and may not set it itself.
        headers,
        expiresAt: new Date(date.getTime() + uploadExpiresIn * 1000).toISOString(),
      }
    },

    async *keys() {
      const seen = new Set<string>()
      const places = [{ bucket, prefix }]
      if (stagingBucket !== undefined) places.push({ bucket: stagingBucket, prefix: stagingPrefix! })
      for (const place of places)
        for await (const name of list(place)) {
          const key = name.slice(place.prefix.length)
          // Only names directly under the prefix that are keys, so a staging prefix inside an empty published prefix is not listed twice.
          if (!name.startsWith(place.prefix) || !KEY_PATTERN.test(key) || seen.has(key)) continue
          seen.add(key)
          yield key
        }
    },
  }

  if (staging) {
    store.publish = async (key) => {
      const target = published(key)
      const from = staged(key)!
      if ((await head(target)) !== null) {
        await remove(from)
        return
      }
      if ((await head(from)) === null)
        throw new VandraError(
          'not_found',
          `The file "${key}" is missing from ${from.bucket}/${stagingPrefix}, so it cannot be published. Upload it again.`,
          { details: { key } },
        )
      await copy(from, target)
      await remove(from)
    }
    store.unpublish = async (key) => {
      const target = published(key)
      const to = staged(key)!
      if ((await head(target)) === null) return
      if ((await head(to)) === null) await copy(target, to)
      await remove(target)
    }
    store.isPublished = async (key) => (await head(published(key))) !== null
  }

  return store
}
