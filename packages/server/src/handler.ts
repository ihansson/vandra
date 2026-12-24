/**
 * The HTTP surface (spec sections 02, 05 and 10). `createHandler` turns a
 * config into a function from `Request` to `Response`, so it runs wherever
 * those exist and mounts inside another app's route.
 *
 * Every route ends in `host.core.call`. There is no behaviour here that the
 * operations layer does not have: the routes only decode the request, pick
 * the operation, and add the headers HTTP needs.
 */
import {
  type Actor,
  type AnyConfig,
  ASSET_TYPE,
  AUTH_ROUTE_ROOT,
  assetKeyOf,
  type ConfigInput,
  createHost,
  DEFAULT_UPLOAD_OPTIONS,
  decodeQuery,
  type Host,
  type HostOptions,
  isAnonymous,
  PLUGIN_ROUTE_ROOT,
  type Query,
  VandraError,
  type WaitUntil,
} from '@vandracms/core'
import { bodyTag, CACHE_TAGS_HEADER, cacheTags, cacheTagsHeader, matches, versionTag } from './cache.js'
import { type Downloader, fetchDownload } from './download.js'
import { changeFeed, EVENTS_PATH } from './events.js'
import { checkHost, checkOrigin, corsHeaders, type OriginPolicy, preflight, requireBody } from './guard.js'
import { OPENAPI_PATH, openApiDocument } from './openapi.js'
import { errorResponse, HttpError, json } from './respond.js'

export interface HandlerOptions extends HostOptions {
  /**
   * Where the handler is mounted, such as `/cms`. Requests outside it get a
   * 404. Defaults to the root.
   */
  basePath?: string
  /**
   * `Cache-Control` for cacheable reads: published content read anonymously
   * through a `GET` route. Defaults to `no-cache`, which lets a cache keep
   * the response and revalidate it with its `ETag`. Reads with credentials
   * are `private`, and draft reads and writes are `no-store`, whatever this
   * says.
   */
  cacheControl?: string
  /**
   * Names, besides localhost, that a local server answers to. A local server
   * refuses other `Host` headers, which is what stops DNS rebinding.
   */
  allowedHosts?: readonly string[]
  /** The largest JSON body accepted, in bytes. Default 10 MB. Uploads use the config's upload limits. */
  maxBodySize?: number
  /**
   * Serve asset files at the path the asset store gives them, such as
   * `/media/<key>`, when that path is on this server. Default true.
   */
  serveAssets?: boolean
  /**
   * Downloads a file for an upload by URL. On Node, pass `downloadUrl` from
   * `@vandracms/server/node`, as `serve` does. Without one, a local server uses
   * `fetchDownload()`, which cannot pin the address it connects to, and a
   * hosted server refuses upload by URL.
   */
  download?: Downloader
  /** Called with every server fault answered with a 5xx status, but not an expected 501 `unsupported`. Defaults to `console.error`. */
  onError?: (error: unknown, request: Request) => void
  /**
   * MCP over streamable HTTP at `/mcp` below `basePath` (spec section 07).
   * Given the host, it returns what answers those requests, such as the HTTP
   * handler from `@vandracms/mcp`. Without it, `/mcp` is a 404.
   */
  mcp?: (host: Host) => McpMount
  /**
   * Keeps the function alive for work hooks and plugin routes start after
   * the response, such as a webhook sent in the background. Pass the
   * platform's own: `waitUntil` from `@vercel/functions`, or Netlify's
   * `context.waitUntil`. On Cloudflare pass it per request instead, as the
   * second argument to the handler. Leave out on a server that keeps running.
   */
  waitUntil?: WaitUntil
}

/** What a platform passes with a request, such as Cloudflare's execution context. */
export interface RequestContext {
  waitUntil?: WaitUntil
}

/**
 * What answers `/mcp`, such as `{ handle: createMcpHandler(host) }` from
 * `@vandracms/mcp`. It gets every method, `OPTIONS` included, with the body
 * unread. The handler applies only the `Host` check of a local server first:
 * authentication, the `Origin` rule and CORS are the mount's, and its
 * response is passed on as it is.
 */
export interface McpMount {
  handle(request: Request): Promise<Response>
  close?(): Promise<void>
}

export interface Handler {
  (request: Request, context?: RequestContext): Promise<Response>
  /** The plugin host the handler runs on. */
  readonly host: Host
  /** Close the MCP mount, then the host and its store. */
  close(): Promise<void>
}

const DEFAULT_MAX_BODY = 10 * 1024 * 1024
const OP_PREFIX = '/v1/op/'
const DOCUMENTS_PREFIX = '/v1/documents/'
const ASSETS_PREFIX = '/v1/assets/'
const MCP_PATH = '/mcp'
/** A key the asset store accepts, used once to learn where it serves files. */
const PROBE_KEY = `${'0'.repeat(64)}.probe`

function isHost(value: unknown): value is Host {
  return (
    typeof value === 'object' &&
    value !== null &&
    'core' in value &&
    'authenticate' in value &&
    typeof (value as Host).authenticate === 'function'
  )
}

function normaliseBasePath(basePath: string | undefined): string {
  if (!basePath || basePath === '/') return ''
  const trimmed = `/${basePath.replace(/^\/+|\/+$/g, '')}`
  if (!/^(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)+$/.test(trimmed))
    throw new VandraError('invalid_schema', `"${basePath}" is not a path to mount the server at.`)
  return trimmed
}

function notFound(path: string): HttpError {
  return new HttpError(404, 'not_found', `There is no route at ${path}.`)
}

function methodNotAllowed(allowed: string): HttpError {
  return new HttpError(405, 'unsupported', `This route answers ${allowed} only.`, {
    headers: { Allow: allowed },
  })
}

/** Read a body into memory, refusing it once it passes `limit` bytes. */
async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit)
    throw new HttpError(413, 'validation', `The request body is larger than the limit of ${limit} bytes.`)
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new HttpError(413, 'validation', `The request body is larger than the limit of ${limit} bytes.`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  const bytes = await readBytes(request, limit)
  if (bytes.byteLength === 0) return {}
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new HttpError(400, 'validation', 'The request body is not valid JSON.')
  }
}

function decodeSegment(segment: string, what: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new HttpError(400, 'validation', `The ${what} in the path is not validly encoded.`)
  }
}

/**
 * Build the handler. Throws at once, with what to change, when the config's
 * plugins do not fit together or a hosted config has no auth plugin.
 */
export function createHandler(config: AnyConfig | ConfigInput | Host, options: HandlerOptions = {}): Handler {
  const basePath = normaliseBasePath(options.basePath)
  // Unpublished and private files are handed out at this server's own route.
  const host = isHost(config)
    ? config
    : createHost(config, { assetRoute: `${basePath}${ASSETS_PREFIX}`, ...options })
  if (host.mode === 'in-process')
    throw new TypeError(
      'An in-process host serves no requests. Create the host with mode "local" or "hosted".',
    )
  const { core } = host
  const policy: OriginPolicy = { origins: host.config.origins, authorization: host.mode !== 'local' }
  // The change feed only reads ids, so the site named in the preview settings may also listen.
  const previewOrigin = host.config.preview?.origin
  const eventsPolicy: OriginPolicy =
    previewOrigin && !policy.origins.includes(previewOrigin)
      ? { ...policy, origins: [...policy.origins, previewOrigin] }
      : policy
  const maxBody = options.maxBodySize ?? DEFAULT_MAX_BODY
  // Each request's waitUntil, set where it comes in and read where core is called.
  const waitUntils = new WeakMap<Request, WaitUntil>()
  function callOptions(request: Request): { waitUntil?: WaitUntil }
  function callOptions(request: Request, actor: Actor): { actor: Actor; waitUntil?: WaitUntil }
  function callOptions(request: Request, actor?: Actor) {
    const waitUntil = waitUntils.get(request)
    return { ...(actor ? { actor } : {}), ...(waitUntil ? { waitUntil } : {}) }
  }
  const uploads = { ...DEFAULT_UPLOAD_OPTIONS, ...host.config.uploads }
  const cacheControl = options.cacheControl ?? 'no-cache'
  // A hosted server must be given a downloader. The fetch one cannot pin
  // addresses, which is fine on a developer's machine and not on a server.
  const download = options.download ?? (host.mode === 'local' ? fetchDownload() : undefined)
  const onError =
    options.onError ??
    ((error: unknown, request: Request) => console.error(`${request.method} ${request.url}`, error))
  const mcp = options.mcp?.(host)

  let assetPrefix: Promise<string | null> | undefined
  /** The URL path files are served at, when the asset store serves them from a path. */
  function assetsPath(): Promise<string | null> {
    const assets = host.config.assets
    if (!assets || options.serveAssets === false) return Promise.resolve(null)
    assetPrefix ??= assets.url(PROBE_KEY).then(
      (url) => (url.startsWith('/') && url.endsWith(PROBE_KEY) ? url.slice(0, -PROBE_KEY.length) : null),
      () => null,
    )
    return assetPrefix
  }

  /** `Cache-Control` and `Vary` for a read. */
  function readHeaders(actor: Actor, draft: boolean): Record<string, string> {
    return {
      'Cache-Control': draft ? 'no-store' : isAnonymous(actor) ? cacheControl : `private, ${cacheControl}`,
      Vary: 'Authorization, Cookie',
    }
  }

  /**
   * Answer a cacheable read: cache tags, an `ETag`, and a 304 when the
   * caller already has it. With a store that has a version token, the tag
   * is known before the read and a match skips it.
   */
  async function cachedRead(
    request: Request,
    actor: Actor,
    read: {
      key: string
      operation: string
      draft: boolean
      query?: Query
      ids?: string[]
      run: () => Promise<unknown>
    },
  ): Promise<Response> {
    const headers: Record<string, string> = readHeaders(actor, read.draft)
    const conditional = request.headers.get('if-none-match')
    let tag: string | undefined
    if (!read.draft && core.store.capabilities.version && core.store.version) {
      tag = await versionTag(await core.store.version(), read.key, actor.id)
      // The shortcut skips the read, and with it the access check, so the
      // check is made here. A caller who may not read gets the refusal below.
      if (matches(conditional, tag) && core.operationsFor(actor).some((op) => op.name === read.operation))
        return new Response(null, { status: 304, headers: { ...headers, ETag: tag } })
    }
    const result = await read.run()
    const body = JSON.stringify(result)
    const tags = cacheTagsHeader(
      cacheTags(core.schema, {
        result,
        ...(read.query ? { query: read.query } : {}),
        ...(read.ids ? { ids: read.ids } : {}),
      }),
    )
    if (tags) headers[CACHE_TAGS_HEADER] = tags
    if (!read.draft) {
      tag ??= await bodyTag(body)
      headers.ETag = tag
      if (matches(conditional, tag)) return new Response(null, { status: 304, headers })
    }
    return new Response(body, {
      status: 200,
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
    })
  }

  async function callOperation(request: Request, name: string): Promise<Response> {
    requireBody(request, 'json')
    checkOrigin(request, policy)
    let input = await readJson(request, maxBody)
    const actor = await host.authenticate(request)

    if (name === 'assets.upload' && typeof input === 'object' && input !== null && 'url' in input)
      input = await uploadInputFromUrl(actor, input as Record<string, unknown>)
    if (name === 'assets.get' && (input as { content?: unknown } | null)?.content === 'stream')
      throw new HttpError(
        400,
        'validation',
        'content: "stream" is for in-process callers. Over HTTP, use base64.',
        {
          details: { path: ['content'] },
        },
      )

    const output = await core.call(name, input, callOptions(request, actor))
    return json(output ?? null, { headers: { 'Cache-Control': 'no-store' } })
  }

  /** Replace `url` with the downloaded file, once the actor is known to be allowed to upload. */
  async function uploadInputFromUrl(
    actor: Actor,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { url, ...rest } = input
    if (typeof url !== 'string')
      throw new HttpError(400, 'validation', '"url" must be a string.', { details: { path: ['url'] } })
    if (rest.base64 !== undefined || rest.body !== undefined)
      throw new HttpError(400, 'validation', 'Pass the file once: as url, or as base64.', {
        details: { path: ['url'] },
      })
    // Check the permission before downloading, so nobody can use the server
    // to fetch files without being allowed to keep them.
    if (!core.operationsFor(actor).some((operation) => operation.name === 'assets.upload'))
      throw new VandraError('forbidden', 'You do not have permission to upload assets.')
    if (!download)
      throw new HttpError(
        501,
        'unsupported',
        "Upload by URL is off on this hosted server, because no downloader was given. On Node, pass `download: downloadUrl` from '@vandracms/server/node' to createHandler.",
        { path: ['url'] },
      )
    const file = await download(url, { maxSize: uploads.maxSize, allowPrivate: uploads.allowPrivateUrls })
    const mimeType =
      rest.mimeType ??
      (file.mimeType && file.mimeType !== 'application/octet-stream' ? file.mimeType : undefined)
    return {
      ...rest,
      filename: rest.filename ?? file.filename ?? 'download',
      ...(mimeType ? { mimeType } : {}),
      body: file.bytes,
    }
  }

  async function upload(request: Request): Promise<Response> {
    requireBody(request, 'upload')
    checkOrigin(request, policy)
    const actor = await host.authenticate(request)
    // The body is the file, so the other inputs are in the query string.
    const params = new URL(request.url).searchParams
    const filename = params.get('filename')
    if (!filename)
      throw new HttpError(400, 'validation', 'An upload needs the file name in the "filename" parameter.', {
        details: { path: ['filename'] },
      })
    const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    const mimeType =
      params.get('mimeType') ?? (type && type !== 'application/octet-stream' ? type : undefined)
    const id = params.get('id')
    const fieldsParam = params.get('fields')
    let fields: unknown
    if (fieldsParam !== null)
      try {
        fields = JSON.parse(fieldsParam)
      } catch {
        throw new HttpError(400, 'validation', 'The "fields" parameter must be JSON.', {
          details: { path: ['fields'] },
        })
      }
    const declared = Number(request.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > uploads.maxSize)
      throw new HttpError(413, 'validation', `The file is larger than the limit of ${uploads.maxSize} bytes.`)
    const output = (await core.call(
      'assets.upload',
      {
        filename,
        ...(mimeType ? { mimeType } : {}),
        body: request.body ?? new Uint8Array(),
        ...(id ? { id } : {}),
        ...(fields !== undefined ? { fields: fields as never } : {}),
      },
      callOptions(request, actor),
    )) as { existing: boolean }
    return json(output, { status: output.existing ? 200 : 201, headers: { 'Cache-Control': 'no-store' } })
  }

  /** A file's response, with the headers that keep an uploaded file from running on this origin. */
  async function sendFile(
    request: Request,
    actor: Actor,
    key: string,
    mimeType: string | undefined,
    published: boolean,
  ): Promise<Response | null> {
    const stream = await host.config.assets!.get(key)
    if (!stream) return null
    if (request.method === 'HEAD') await stream.cancel().catch(() => {})
    return new Response(request.method === 'HEAD' ? null : stream, {
      status: 200,
      headers: {
        'Content-Type': mimeType ?? 'application/octet-stream',
        // The file's name is its content, so a published one never changes.
        'Cache-Control':
          published && isAnonymous(actor) ? 'public, max-age=31536000, immutable' : 'private, no-store',
        Vary: 'Authorization, Cookie',
        // Uploaded files are shown, never run (spec section 10). This keeps an
        // SVG or a mislabelled HTML file from running script on this origin.
        'Content-Security-Policy':
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        [CACHE_TAGS_HEADER]: `type:${ASSET_TYPE}`,
      },
    })
  }

  /** A read that a caller without draft access fails, answered as nothing found. */
  async function draftOrNothing<T>(read: () => Promise<T>): Promise<T | undefined> {
    if (!core.capabilities.drafts) return undefined
    return read().catch((error: unknown) => {
      if (error instanceof VandraError && (error.code === 'forbidden' || error.code === 'unauthenticated'))
        return undefined
      throw error
    })
  }

  /**
   * A file from the asset store, found through its asset document so the
   * caller's read rules apply: a file whose asset is only a draft is served
   * only to someone who may read drafts.
   */
  async function serveAsset(request: Request, prefix: string, pathname: string): Promise<Response | null> {
    const key = pathname.slice(prefix.length)
    if (!/^[a-f0-9]{64}(\.[a-z0-9]{1,10})?$/.test(key)) return null
    const actor = await host.authenticate(request)
    const hash = `sha256:${key.split('.')[0]}`
    const find = async (perspective: 'published' | 'draft') => {
      const found = await core.call(
        'documents.query',
        {
          from: ASSET_TYPE,
          where: { hash: { eq: hash } } as never,
          select: { mimeType: true } as never,
          limit: 1,
          perspective,
        },
        callOptions(request, actor),
      )
      return found.items[0] as { mimeType?: string } | undefined
    }
    let asset = await find('published')
    const published = asset !== undefined
    asset ??= await draftOrNothing(() => find('draft'))
    if (!asset) return null
    return sendFile(request, actor, key, asset.mimeType, published)
  }

  /**
   * `GET /v1/assets/:id` (spec section 06): an asset's file by the asset's
   * id, with the same read rules as documents. Core hands out this URL for
   * unpublished uploads on a store that keeps them private, and for every
   * file under `publicRead: false` when the store cannot sign URLs.
   */
  async function assetById(request: Request, id: string): Promise<Response> {
    const actor = await host.authenticate(request)
    let found = await core.call('assets.get', { id, perspective: 'published' }, callOptions(request, actor))
    const published = found.asset !== null
    if (!published)
      found =
        (await draftOrNothing(() =>
          core.call('assets.get', { id, perspective: 'draft' }, callOptions(request, actor)),
        )) ?? found
    const asset = found.asset as { _id: string; mimeType?: string; hash?: string; filename?: string } | null
    const answer = asset
      ? await sendFile(request, actor, assetKeyOf(asset as never), asset.mimeType, published)
      : null
    if (!answer)
      throw new HttpError(404, 'not_found', `There is no asset with the id "${id}".`, { details: { id } })
    return answer
  }

  /** `GET /v1/openapi.json`: the operations this caller may run. */
  async function openApi(request: Request): Promise<Response> {
    const actor = await host.authenticate(request)
    const body = JSON.stringify(
      openApiDocument({
        basePath,
        operations: core.operationsFor(actor),
        assets: host.config.assets !== undefined,
        mcp: mcp !== undefined,
      }),
    )
    const tag = await bodyTag(body)
    const headers = { ...readHeaders(actor, false), ETag: tag }
    if (matches(request.headers.get('if-none-match'), tag))
      return new Response(null, { status: 304, headers })
    return new Response(body, {
      status: 200,
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
    })
  }

  async function route(request: Request, pathname: string, path: string): Promise<Response> {
    const method = request.method === 'HEAD' ? 'GET' : request.method

    if (path === MCP_PATH)
      throw new HttpError(404, 'not_found', 'MCP over HTTP is not enabled on this server.')

    if (path === OPENAPI_PATH) {
      if (method !== 'GET') throw methodNotAllowed('GET')
      return openApi(request)
    }

    if (path.startsWith(AUTH_ROUTE_ROOT) || path.startsWith(PLUGIN_ROUTE_ROOT)) {
      const answer = await host.route(request, path, callOptions(request))
      if (answer) return answer
      throw notFound(path)
    }

    if (path === EVENTS_PATH) {
      if (method !== 'GET') throw methodNotAllowed('GET')
      const actor = await host.authenticate(request)
      return changeFeed({ core, actor, signal: request.signal })
    }

    if (path.startsWith(OP_PREFIX)) {
      if (method !== 'POST') throw methodNotAllowed('POST')
      return callOperation(request, decodeSegment(path.slice(OP_PREFIX.length), 'operation name'))
    }

    if (path === '/v1/query') {
      if (method === 'POST') {
        requireBody(request, 'json')
        checkOrigin(request, policy)
        const query = (await readJson(request, maxBody)) as Query
        const actor = await host.authenticate(request)
        const result = await core.call('documents.query', query, callOptions(request, actor))
        const tags = cacheTagsHeader(cacheTags(core.schema, { query, result }))
        return json(result, {
          headers: { 'Cache-Control': 'no-store', ...(tags ? { [CACHE_TAGS_HEADER]: tags } : {}) },
        })
      }
      if (method !== 'GET') throw methodNotAllowed('GET, POST')
      const q = new URL(request.url).searchParams.get('q')
      if (q === null)
        throw new HttpError(400, 'invalid_query', 'GET /v1/query needs the query in the "q" parameter.')
      const query = decodeQuery(q)
      const actor = await host.authenticate(request)
      return cachedRead(request, actor, {
        key: `query:${q}`,
        operation: 'documents.query',
        draft: (query as { perspective?: unknown } | null)?.perspective === 'draft',
        query,
        run: () => core.call('documents.query', query, callOptions(request, actor)),
      })
    }

    if (path.startsWith(DOCUMENTS_PREFIX)) {
      if (method !== 'GET') throw methodNotAllowed('GET')
      const id = decodeSegment(path.slice(DOCUMENTS_PREFIX.length), 'document id')
      const actor = await host.authenticate(request)
      return cachedRead(request, actor, {
        key: `document:${id}`,
        operation: 'documents.get',
        draft: false,
        ids: [id],
        run: () => core.call('documents.get', { id, perspective: 'published' }, callOptions(request, actor)),
      })
    }

    if (path === '/v1/assets') {
      if (method !== 'PUT') throw methodNotAllowed('PUT')
      return upload(request)
    }

    if (path.startsWith(ASSETS_PREFIX)) {
      if (method !== 'GET') throw methodNotAllowed('GET')
      if (!host.config.assets) throw notFound(path)
      return assetById(request, decodeSegment(path.slice(ASSETS_PREFIX.length), 'asset id'))
    }

    if (method === 'GET') {
      const prefix = await assetsPath()
      if (prefix && pathname.startsWith(prefix)) {
        const answer = await serveAsset(request, prefix, pathname)
        if (answer) return answer
      }
    }

    throw notFound(path)
  }

  async function handle(request: Request, requestContext?: RequestContext): Promise<Response> {
    const keepAlive = requestContext?.waitUntil ?? options.waitUntil
    if (keepAlive) waitUntils.set(request, keepAlive)
    const url = new URL(request.url)
    const pathname = url.pathname
    let response: Response
    try {
      if (host.mode === 'local') checkHost(request, options.allowedHosts)
      // The MCP mount does its own auth, Origin rule and CORS.
      if (mcp && pathname === `${basePath}${MCP_PATH}`) return await mcp.handle(request)
      if (request.method === 'OPTIONS')
        return preflight(request, pathname === `${basePath}${EVENTS_PATH}` ? eventsPolicy : policy)
      const inside = basePath === '' || pathname === basePath || pathname.startsWith(`${basePath}/`)
      if (inside) response = await route(request, pathname, pathname.slice(basePath.length) || '/')
      else {
        // Files are served at the asset store's own path, which may lie
        // outside where the API is mounted.
        const prefix = await assetsPath()
        const answer =
          prefix && pathname.startsWith(prefix) && (request.method === 'GET' || request.method === 'HEAD')
            ? await serveAsset(request, prefix, pathname)
            : null
        if (!answer) throw notFound(pathname)
        response = answer
      }
    } catch (error) {
      response = errorResponse(error, (e) => onError(e, request))
    }
    const cors = corsHeaders(request, pathname === `${basePath}${EVENTS_PATH}` ? eventsPolicy : policy)
    if (Object.keys(cors).length === 0 && request.method !== 'HEAD') return response
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(cors)) {
      if (name === 'Vary' && headers.has('Vary')) headers.set('Vary', `${headers.get('Vary')}, ${value}`)
      else headers.set(name, value)
    }
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  async function close(): Promise<void> {
    try {
      await mcp?.close?.()
    } finally {
      await host.close()
    }
  }

  return Object.assign(handle, { host, close }) as Handler
}
