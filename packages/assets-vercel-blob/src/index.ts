/**
 * `@vandracms/assets-vercel-blob` (spec section 06): an asset store that keeps
 * files in Vercel Blob.
 *
 * ```ts
 * import { vercelBlobAssets } from '@vandracms/assets-vercel-blob'
 * export default defineConfig({
 *   assets: vercelBlobAssets({
 *     access: 'public',
 *     staging: { token: process.env.BLOB_DRAFTS_READ_WRITE_TOKEN },
 *   }),
 * })
 * ```
 *
 * A Blob store is public or private as a whole. Published files are kept
 * under `prefix` in the main store. Unpublished uploads wait in a private
 * store: the main store itself when it is private, or a second store when it
 * is public (`staging`). Browsers upload straight to Blob with a presigned
 * `PUT` (`signedUpload`); the file lands under `incoming/` and is admitted
 * only after the server has checked its SHA-256 against its key. A private
 * store's `url` is a presigned, expiring `GET` (`signedRead`).
 */
import { createHash } from 'node:crypto'
import { type AssetMeta, type AssetStore, type SignedUpload, VandraError } from '@vandracms/core'
import * as sdk from '@vercel/blob'

/** How the store reaches one Blob store. Each field defaults as in `@vercel/blob`. */
export interface BlobStoreCredentials {
  /** A read-write token. Default `BLOB_READ_WRITE_TOKEN`, unless OIDC is set up. */
  token?: string
  /** The store id, for OIDC. Default `BLOB_STORE_ID`. */
  storeId?: string
  /** A Vercel OIDC token. Default `VERCEL_OIDC_TOKEN`, which Vercel sets on deployments. */
  oidcToken?: string
}

/** Where unpublished uploads wait: another, private store, and the prefix in it. */
export interface BlobStagingOptions extends BlobStoreCredentials {
  /** Prepended to every unpublished key. Default `staging/`. */
  prefix?: string
}

/** The `@vercel/blob` functions the store calls. Replace them only in tests. */
export interface BlobClient {
  put: typeof sdk.put
  head: typeof sdk.head
  get: typeof sdk.get
  del: typeof sdk.del
  copy: typeof sdk.copy
  list: (options?: sdk.ListCommandOptions) => Promise<sdk.ListBlobResult>
  issueSignedToken: typeof sdk.issueSignedToken
  presignUrl: typeof sdk.presignUrl
}

export interface VercelBlobAssetsOptions extends BlobStoreCredentials {
  /**
   * Whether the main store is public or private, as chosen when it was
   * created. A public store serves published files at stable addresses; a
   * private one only through presigned, expiring URLs.
   */
  access: 'public' | 'private'
  /** Prepended to every published key, such as `media/`. Default `media/`. Use `''` for none. */
  prefix?: string
  /**
   * Keep new uploads private until a document that uses them is published.
   * On a private store, `true` (the default) keeps them under `staging/` in
   * the same store. A public store cannot hold private files, so it needs a
   * second, private store here, or `false`: then every upload is public from
   * the moment it is uploaded.
   */
  staging?: boolean | BlobStagingOptions
  /**
   * Public store only: the address published files are served from, such as
   * a domain in front of the store. `url` is this plus `prefix` plus the key.
   * Default `https://<store id>.public.blob.vercel-storage.com`.
   */
  publicUrl?: string
  /**
   * Take direct uploads from the browser (`signedUpload`). Default true. The
   * server reads each one back once to check its SHA-256, so turn this off to
   * send every file through the server instead.
   */
  directUploads?: boolean
  /** Seconds a direct-upload URL works for. Default 900 (15 minutes). */
  uploadExpiresIn?: number
  /** Private store: seconds a read URL works for when `url` is not given `expiresIn`. Default 3600. */
  readExpiresIn?: number
  /** Seconds browsers and the CDN may cache a file. Default one year, since a key is its content's hash. */
  cacheMaxAge?: number
  /** Accept SVG files. Default false: an SVG can carry script. */
  allowSvg?: boolean
  /** More file extensions to accept, beside `DEFAULT_EXTENSIONS`, without the dot. */
  extensions?: readonly string[]
  /** Replace the `@vercel/blob` functions, for tests. */
  client?: Partial<BlobClient>
}

/**
 * A request to Vercel Blob that failed or that Blob refused. It is
 * deliberately not a `VandraError`: the server answers it as an internal
 * error and logs it, so the store, the path and Blob's own words reach
 * whoever runs the server and not whoever called the API.
 */
export class VercelBlobError extends Error {
  override readonly name = 'VercelBlobError'
}

export interface VercelBlobAssetStore extends AssetStore {
  readonly access: 'public' | 'private'
  readonly prefix: string
  /** Where unpublished uploads wait, or undefined when staging is off. */
  readonly stagingPrefix: string | undefined
  /** Where direct uploads land until their hash is checked. */
  readonly incomingPrefix: string
  /** The size of a file, admitting a direct upload first if its hash checks out. */
  stat(key: string): Promise<{ size: number } | null>
  keys(): AsyncIterable<string>
}

/**
 * The `x-api-version` a browser sends with a direct upload: the Blob API
 * version of the `@vercel/blob` release this package is built against. A
 * test checks it against the installed release.
 */
export const BLOB_API_VERSION = '13'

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

/** Content types a browser would run or render as a page; stored as `application/octet-stream` instead. */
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

/** From this size a file is sent in parts, which Blob retries one by one. */
const MULTIPART_FROM = 100 * 1024 * 1024
const MAX_EXPIRES = 604_800
const ONE_YEAR = 31_536_000
/** A key core makes from a hash: 64 hex digits and maybe an extension. */
const HASH_KEY = /^([0-9a-f]{64})(?:\.[A-Za-z0-9]+)?$/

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
      `vercelBlobAssets \`${option}\` must be a relative path prefix such as "media/", not ${JSON.stringify(raw)}.`,
    )
  return prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`
}

function checkSeconds(
  value: number | undefined,
  fallback: number,
  option: string,
  min: number,
  max: number,
): number {
  const seconds = value ?? fallback
  if (!Number.isInteger(seconds) || seconds < min || seconds > max)
    invalidOption(`vercelBlobAssets \`${option}\` must be a whole number of seconds from ${min} to ${max}.`)
  return seconds
}

/** The SDK's credential options for a store, leaving out what is not set so the SDK's own defaults apply. */
function credentialsOf(source: BlobStoreCredentials): BlobStoreCredentials {
  const out: BlobStoreCredentials = {}
  if (source.token) out.token = source.token
  if (source.storeId) out.storeId = source.storeId
  if (source.oidcToken) out.oidcToken = source.oidcToken
  return out
}

/** The store id a store's credentials name, found as `@vercel/blob` finds it. */
function storeIdOf(
  credentials: BlobStoreCredentials,
  env: Record<string, string | undefined>,
): string | undefined {
  // A read-write token is `vercel_blob_rw_<store id>_<secret>`.
  const fromToken = (token: string | undefined) => token?.split('_')[3] || undefined
  const strip = (id: string | undefined) => id?.trim().replace(/^store_/, '') || undefined
  return (
    fromToken(credentials.token) ??
    strip(credentials.storeId) ??
    strip(env.BLOB_STORE_ID) ??
    fromToken(env.BLOB_READ_WRITE_TOKEN)
  )
}

/** One store and a prefix in it. */
interface Place {
  /** Which store: places in the same store copy between themselves on Blob's side. */
  store: 'main' | 'staging'
  access: 'public' | 'private'
  prefix: string
  credentials: BlobStoreCredentials
}

export function vercelBlobAssets(options: VercelBlobAssetsOptions): VercelBlobAssetStore {
  if (!options || (options.access !== 'public' && options.access !== 'private'))
    invalidOption(
      "vercelBlobAssets needs `access`: 'public' or 'private', as chosen when the Blob store was created.",
    )
  const env = typeof process === 'undefined' ? {} : process.env
  const client: BlobClient = {
    put: sdk.put,
    head: sdk.head,
    get: sdk.get,
    del: sdk.del,
    copy: sdk.copy,
    list: sdk.list,
    issueSignedToken: sdk.issueSignedToken,
    presignUrl: sdk.presignUrl,
    ...options.client,
  }
  const access = options.access
  const mainCredentials = credentialsOf(options)
  const prefix = normalizePrefix(options.prefix, 'media/', 'prefix')
  const main: Place = { store: 'main', access, prefix, credentials: mainCredentials }

  const stagingOption = options.staging ?? (access === 'private' ? true : undefined)
  if (stagingOption === undefined)
    invalidOption(
      'vercelBlobAssets on a public store needs a private store for unpublished uploads, since a public store cannot keep a file private. Pass `staging: { token }` with a second, private store, or `staging: false` to make every upload public at once.',
    )
  let staged: Place | undefined
  if (stagingOption === true) {
    if (access === 'public')
      invalidOption(
        'vercelBlobAssets `staging: true` keeps drafts in the same store, which a public store cannot keep private. Pass `staging: { token }` with a second, private store.',
      )
    staged = { store: 'main', access, prefix: 'staging/', credentials: mainCredentials }
  } else if (typeof stagingOption === 'object' && stagingOption !== null) {
    const credentials = credentialsOf(stagingOption)
    if (!credentials.token && !credentials.storeId)
      invalidOption(
        "vercelBlobAssets `staging` needs the second store's `token`, or its `storeId` for OIDC. Without them it would use the main store.",
      )
    staged = {
      store: 'staging',
      access: 'private',
      prefix: normalizePrefix(stagingOption.prefix, 'staging/', 'staging.prefix'),
      credentials,
    }
  } else if (stagingOption !== false)
    invalidOption('vercelBlobAssets `staging` must be true, false or a store.')
  if (staged && staged.store === main.store && staged.prefix === main.prefix)
    invalidOption(
      'vercelBlobAssets needs a staging prefix apart from `prefix`, or unpublished uploads are public.',
    )

  // Direct uploads land here, in the private store when there is one, until their hash is checked.
  const incoming: Place = { ...(staged ?? main), prefix: 'incoming/' }
  for (const place of [main, staged])
    if (place && place.store === incoming.store && place.prefix === incoming.prefix)
      invalidOption(
        'vercelBlobAssets prefixes cannot be "incoming/", which holds direct uploads until they are checked.',
      )

  const directUploads = options.directUploads ?? true
  const uploadExpiresIn = checkSeconds(options.uploadExpiresIn, 900, 'uploadExpiresIn', 1, MAX_EXPIRES)
  const readExpiresIn = checkSeconds(options.readExpiresIn, 3600, 'readExpiresIn', 1, MAX_EXPIRES)
  // Blob's own minimum is a minute.
  const cacheMaxAge = checkSeconds(options.cacheMaxAge, ONE_YEAR, 'cacheMaxAge', 60, 10 * ONE_YEAR)
  const allowSvg = options.allowSvg ?? false

  if (options.publicUrl !== undefined && access === 'private')
    invalidOption(
      'vercelBlobAssets `publicUrl` is for a public store. A private store serves files through signed URLs.',
    )
  let publicUrl = options.publicUrl?.replace(/\/+$/, '')
  if (publicUrl !== undefined) {
    try {
      new URL(publicUrl)
    } catch {
      if (!publicUrl.startsWith('/'))
        invalidOption(`vercelBlobAssets \`publicUrl\` ${JSON.stringify(options.publicUrl)} is not a URL.`)
    }
  } else if (access === 'public') {
    const storeId = storeIdOf(mainCredentials, env)
    if (!storeId)
      invalidOption(
        'vercelBlobAssets cannot tell which Blob store serves the files: pass `token` or `storeId`, set BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID, or pass `publicUrl`.',
      )
    publicUrl = `https://${storeId.toLowerCase()}.public.blob.vercel-storage.com`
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

  function contentType(meta: AssetMeta | undefined): string {
    const type = typeof meta?.mimeType === 'string' && meta.mimeType.trim() ? meta.mimeType.trim() : ''
    if (!type || isActiveType(type, allowSvg) || /[\r\n,]/.test(type)) return 'application/octet-stream'
    return type
  }

  /** Runs a Blob call, turning its failures into `VercelBlobError`s that say what was being done. */
  async function call<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof VandraError || error instanceof VercelBlobError) throw error
      throw new VercelBlobError(
        `Vercel Blob could not ${what}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  /** A file's size and type, or null. */
  async function head(place: Place, key: string): Promise<{ size: number; contentType: string } | null> {
    const pathname = place.prefix + key
    return call(`look up ${pathname}`, async () => {
      try {
        const found = await client.head(pathname, place.credentials)
        return { size: found.size, contentType: found.contentType }
      } catch (error) {
        if (error instanceof sdk.BlobNotFoundError) return null
        throw error
      }
    })
  }

  async function read(place: Place, key: string): Promise<ReadableStream<Uint8Array> | null> {
    const pathname = place.prefix + key
    const found = await call(`read ${pathname}`, async () => {
      try {
        // Not from the CDN's cache, so a file deleted or moved a moment ago is not read.
        return await client.get(pathname, { access: place.access, useCache: false, ...place.credentials })
      } catch (error) {
        if (error instanceof sdk.BlobNotFoundError) return null
        throw error
      }
    })
    if (found === null || found.statusCode !== 200) return null
    return found.stream
  }

  async function write(
    place: Place,
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    type: string,
    size: number | undefined,
  ): Promise<void> {
    const pathname = place.prefix + key
    const payload =
      body instanceof Uint8Array ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : body
    await call(`store ${pathname}`, () =>
      client.put(pathname, payload, {
        access: place.access,
        addRandomSuffix: false,
        // The key is the content's hash, so a file already there holds these bytes.
        allowOverwrite: true,
        contentType: type,
        cacheControlMaxAge: cacheMaxAge,
        multipart: (size ?? 0) >= MULTIPART_FROM,
        ...place.credentials,
      }),
    )
  }

  async function remove(place: Place, key: string): Promise<void> {
    const pathname = place.prefix + key
    await call(`delete ${pathname}`, () => client.del(pathname, place.credentials))
  }

  /** Copies a file between places: on Blob's side within a store, else streamed through this server. */
  async function copy(from: Place, to: Place, key: string): Promise<void> {
    const source = from.prefix + key
    const target = to.prefix + key
    const info = await head(from, key)
    if (info === null) throw new VercelBlobError(`Vercel Blob has no ${source} to copy to ${target}.`)
    if (from.store === to.store) {
      await call(`copy ${source} to ${target}`, () =>
        client.copy(source, target, {
          access: to.access,
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: info.contentType,
          cacheControlMaxAge: cacheMaxAge,
          ...to.credentials,
        }),
      )
      return
    }
    const body = await read(from, key)
    if (body === null) throw new VercelBlobError(`Vercel Blob lost ${source} while copying it to ${target}.`)
    await write(to, key, body, info.contentType, info.size)
  }

  async function* list(place: Place): AsyncIterable<string> {
    let cursor: string | undefined
    do {
      const page = await call(`list ${place.prefix}`, () =>
        client.list({ prefix: place.prefix, ...(cursor ? { cursor } : {}), ...place.credentials }),
      )
      for (const blob of page.blobs) yield blob.pathname
      cursor = page.hasMore ? page.cursor : undefined
    } while (cursor)
  }

  /**
   * Admits a direct upload: reads it from `incoming/`, checks its SHA-256
   * against the key, and moves it to where `put` would have put it. A file
   * that does not match is deleted and refused.
   */
  async function admit(key: string): Promise<number> {
    const expected = HASH_KEY.exec(key)?.[1]
    const body = await read(incoming, key)
    if (body === null)
      throw new VercelBlobError(`Vercel Blob lost ${incoming.prefix}${key} while checking it.`)
    const hash = createHash('sha256')
    let size = 0
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      size += value.byteLength
    }
    if (hash.digest('hex') !== expected) {
      await remove(incoming, key)
      throw new VandraError(
        'validation',
        'The uploaded file does not match the SHA-256 it was announced with, so it was removed. Upload the file again.',
        { path: ['hash'], details: { key } },
      )
    }
    await copy(incoming, staged ?? main, key)
    await remove(incoming, key)
    return size
  }

  /** Signing material for reads from the private main store, reused until it would expire. */
  let readGrant: sdk.IssuedSignedToken | undefined
  async function readToken(until: number): Promise<sdk.IssuedSignedToken> {
    if (readGrant && readGrant.validUntil >= until) return readGrant
    // Long enough for this URL and the next hour's, so most URLs are signed without asking Blob.
    const validUntil = Math.min(until + 3_600_000, Date.now() + MAX_EXPIRES * 1000)
    readGrant = await call('issue a signed read token', () =>
      client.issueSignedToken({ pathname: '*', operations: ['get'], validUntil, ...mainCredentials }),
    )
    return readGrant
  }

  const store: VercelBlobAssetStore = {
    name: 'vercel-blob',
    capabilities: {
      ...(directUploads ? { signedUpload: true } : {}),
      ...(access === 'private' ? { signedRead: true } : {}),
      ...(staged ? { staging: true } : {}),
    },
    access,
    prefix,
    stagingPrefix: staged?.prefix,
    incomingPrefix: incoming.prefix,

    async put(key, body, meta) {
      checkKind(key)
      if ((await head(main, key)) !== null || (staged && (await head(staged, key)) !== null)) {
        if (!(body instanceof Uint8Array)) await body.cancel().catch(() => {})
        return
      }
      const size = body instanceof Uint8Array ? body.byteLength : meta?.size
      await write(staged ?? main, key, body, contentType(meta), size)
    },

    async get(key) {
      checkKey(key)
      return (await read(main, key)) ?? (staged ? await read(staged, key) : null)
    },

    async stat(key) {
      checkKey(key)
      const found = (await head(main, key)) ?? (staged ? await head(staged, key) : null)
      if (found !== null) return { size: found.size }
      // A direct upload is not there until its hash has been checked.
      if (!directUploads || !HASH_KEY.test(key) || (await head(incoming, key)) === null) return null
      return { size: await admit(key) }
    },

    async delete(key) {
      checkKey(key)
      for (const place of [main, staged, incoming]) if (place) await remove(place, key)
    },

    async url(key, opts) {
      checkKey(key)
      const pathname = prefix + key
      if (publicUrl !== undefined)
        return `${publicUrl}/${pathname.split('/').map(encodeURIComponent).join('/')}`
      const seconds = Math.min(Math.max(Math.floor(opts?.expiresIn ?? readExpiresIn), 1), MAX_EXPIRES)
      const validUntil = Date.now() + seconds * 1000
      const token = await readToken(validUntil)
      const { presignedUrl } = await call(`sign a read URL for ${pathname}`, () =>
        client.presignUrl(token, { operation: 'get', pathname, validUntil, access }),
      )
      return presignedUrl
    },

    async *keys() {
      const seen = new Set<string>()
      for (const place of [main, staged, incoming]) {
        if (!place) continue
        for await (const pathname of list(place)) {
          const key = pathname.slice(place.prefix.length)
          // Only names directly under the prefix that are keys, so another prefix nested in this one is skipped.
          if (!pathname.startsWith(place.prefix) || !KEY_PATTERN.test(key) || seen.has(key)) continue
          seen.add(key)
          yield key
        }
      }
    },
  }

  if (directUploads)
    store.signedUploadUrl = async (key, meta): Promise<SignedUpload> => {
      checkKind(key)
      if (!HASH_KEY.test(key))
        throw new VandraError('validation', "A direct upload needs a key made from the file's SHA-256.", {
          details: { key },
        })
      if (!Number.isInteger(meta?.size) || meta.size < 0)
        throw new VandraError('validation', 'A direct upload needs the file size.', { path: ['size'] })
      const type = contentType(meta)
      const pathname = incoming.prefix + key
      const validUntil = Date.now() + uploadExpiresIn * 1000
      const limits = { maximumSizeInBytes: Math.max(meta.size, 1), allowedContentTypes: [type] }
      // Scoped to this one path, size and type: Blob refuses a larger file or another type.
      const token = await call(`issue an upload token for ${pathname}`, () =>
        client.issueSignedToken({
          pathname,
          operations: ['put'],
          validUntil,
          ...limits,
          ...incoming.credentials,
        }),
      )
      const { presignedUrl } = await call(`sign an upload URL for ${pathname}`, () =>
        client.presignUrl(token, {
          operation: 'put',
          pathname,
          validUntil,
          access: incoming.access,
          ...limits,
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: cacheMaxAge,
        }),
      )
      return {
        url: presignedUrl,
        method: 'PUT',
        headers: {
          'x-api-version': BLOB_API_VERSION,
          'x-vercel-blob-access': incoming.access,
          'x-vercel-blob-store-id': sdk.parseStoreIdFromDelegationToken(token.delegationToken),
          'x-content-type': type,
        },
        expiresAt: new Date(validUntil).toISOString(),
      }
    }

  if (staged) {
    const drafts = staged
    store.publish = async (key) => {
      checkKey(key)
      if ((await head(main, key)) !== null) return remove(drafts, key)
      if ((await head(drafts, key)) === null)
        throw new VandraError(
          'not_found',
          `The file "${key}" is missing from the Blob store's ${drafts.prefix}, so it cannot be published. Upload it again.`,
          { details: { key } },
        )
      await copy(drafts, main, key)
      await remove(drafts, key)
    }
    store.unpublish = async (key) => {
      checkKey(key)
      if ((await head(main, key)) === null) return
      if ((await head(drafts, key)) === null) await copy(main, drafts, key)
      await remove(main, key)
    }
    store.isPublished = async (key) => {
      checkKey(key)
      return (await head(main, key)) !== null
    }
  }

  return store
}
