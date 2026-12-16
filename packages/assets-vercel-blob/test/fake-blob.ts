/**
 * A stand-in for Vercel Blob: the `@vercel/blob` functions the store calls,
 * kept in memory, refusing what Blob refuses. `presignUrl` is the real one
 * from `@vercel/blob`, so the URLs are built as Blob builds them, and the
 * fake's `upload` and `fetch` play the browser that uses them.
 */
import * as sdk from '@vercel/blob'
import type { BlobClient } from '../src/index.js'

interface Stored {
  bytes: Uint8Array
  contentType: string
  cacheControlMaxAge: number | undefined
  uploadedAt: Date
}

interface Store {
  id: string
  access: 'public' | 'private'
  files: Map<string, Stored>
  secret: string
}

interface Grant {
  storeId: string
  pathname: string
  operations: string[]
  validUntil: number
  maximumSizeInBytes?: number
  allowedContentTypes?: string[]
}

export interface FakeBlob {
  client: BlobClient
  /** Makes a store and returns its read-write token. */
  createStore(id: string, access: 'public' | 'private'): string
  files(storeId: string): Map<string, Stored>
  /** How often each function was called. */
  calls: Record<string, number>
  /** Plays a browser sending a direct upload to a URL from `signedUploadUrl`. */
  upload(url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array }): Response
  /** Plays a browser reading a presigned URL. */
  fetch(url: string): Response
}

const base64url = (text: string) => Buffer.from(text).toString('base64url')

export function createFakeBlob(options: { pageSize?: number } = {}): FakeBlob {
  const stores = new Map<string, Store>()
  const calls: Record<string, number> = {}
  const pageSize = options.pageSize ?? 1000
  const now = () => Date.now()
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1
  }

  /** The store a call's credentials name, as the SDK resolves them. */
  function storeOf(credentials: { token?: string; storeId?: string }): Store {
    const id = credentials.token?.split('_')[3] ?? credentials.storeId?.replace(/^store_/, '')
    const store = id ? stores.get(id) : undefined
    if (!store) throw new sdk.BlobStoreNotFoundError()
    if (credentials.token && credentials.token !== `vercel_blob_rw_${store.id}_${store.secret}`)
      throw new sdk.BlobAccessError()
    return store
  }

  function checkAccess(store: Store, access: string | undefined): void {
    if (access !== store.access)
      throw new sdk.BlobError(`Cannot use ${access} access on a ${store.access} store.`)
  }

  async function bytesOf(body: unknown): Promise<Uint8Array> {
    if (body instanceof Uint8Array) return new Uint8Array(body)
    if (typeof body === 'string') return new TextEncoder().encode(body)
    if (body instanceof ReadableStream) return new Uint8Array(await new Response(body).arrayBuffer())
    throw new Error(`The fake does not take a ${typeof body} body.`)
  }

  function urlOf(store: Store, pathname: string): string {
    return `https://${store.id.toLowerCase()}.${store.access}.blob.vercel-storage.com/${pathname}`
  }

  function save(store: Store, pathname: string, file: Omit<Stored, 'uploadedAt'>, allowOverwrite?: boolean) {
    if (store.files.has(pathname) && !allowOverwrite)
      throw new sdk.BlobError(`This blob already exists, use \`allowOverwrite: true\` to overwrite it.`)
    store.files.set(pathname, { ...file, uploadedAt: new Date(now()) })
    return {
      url: urlOf(store, pathname),
      downloadUrl: `${urlOf(store, pathname)}?download=1`,
      pathname,
      contentType: file.contentType,
      contentDisposition: 'inline',
      etag: `"${file.bytes.byteLength}"`,
    }
  }

  const issued = new Map<string, Grant>()
  /** Every URL signed, since a signature covers the path and every limit in it. */
  const signed = new Set<string>()

  const client: BlobClient = {
    put: (async (pathname: string, body: unknown, opts: sdk.PutCommandOptions) => {
      count('put')
      const store = storeOf(opts)
      checkAccess(store, opts.access)
      if (opts.addRandomSuffix) throw new Error('The store must not ask for a random suffix.')
      if (opts.cacheControlMaxAge !== undefined && opts.cacheControlMaxAge < 60)
        throw new sdk.BlobError('cacheControlMaxAge must be at least 60.')
      return save(
        store,
        pathname,
        {
          bytes: await bytesOf(body),
          contentType: opts.contentType ?? 'application/octet-stream',
          cacheControlMaxAge: opts.cacheControlMaxAge,
        },
        opts.allowOverwrite,
      )
    }) as BlobClient['put'],

    async head(pathname, opts = {}) {
      count('head')
      const store = storeOf(opts)
      const file = store.files.get(pathname)
      if (!file) throw new sdk.BlobNotFoundError()
      return {
        size: file.bytes.byteLength,
        uploadedAt: file.uploadedAt,
        pathname,
        contentType: file.contentType,
        contentDisposition: 'inline',
        url: urlOf(store, pathname),
        downloadUrl: urlOf(store, pathname),
        cacheControl: `public, max-age=${file.cacheControlMaxAge ?? 2_592_000}`,
        etag: `"${file.bytes.byteLength}"`,
      }
    },

    async get(pathname, opts) {
      count('get')
      const store = storeOf(opts)
      checkAccess(store, opts.access)
      const file = store.files.get(pathname)
      if (!file) return null
      const bytes = file.bytes
      let offset = 0
      // In chunks, as a network read would be.
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.byteLength) return controller.close()
          controller.enqueue(bytes.slice(offset, offset + 65_536))
          offset += 65_536
        },
      })
      return {
        statusCode: 200,
        stream,
        headers: new Headers() as never,
        blob: {
          url: urlOf(store, pathname),
          downloadUrl: urlOf(store, pathname),
          pathname,
          contentDisposition: 'inline',
          cacheControl: '',
          uploadedAt: file.uploadedAt,
          etag: '',
          contentType: file.contentType,
          size: bytes.byteLength,
        },
      }
    },

    async del(pathnames, opts = {}) {
      count('del')
      const store = storeOf(opts)
      for (const pathname of Array.isArray(pathnames) ? pathnames : [pathnames]) store.files.delete(pathname)
    },

    async copy(from, to, opts) {
      count('copy')
      const store = storeOf(opts)
      checkAccess(store, opts.access)
      const file = store.files.get(from)
      if (!file) throw new sdk.BlobNotFoundError()
      return save(
        store,
        to,
        {
          bytes: file.bytes,
          // Copy keeps nothing of the source's settings, as Blob's own does not.
          contentType: opts.contentType ?? 'application/octet-stream',
          cacheControlMaxAge: opts.cacheControlMaxAge,
        },
        opts.allowOverwrite,
      )
    },

    async list(opts = {}) {
      count('list')
      const store = storeOf(opts)
      const names = [...store.files.keys()].filter((name) => name.startsWith(opts.prefix ?? '')).sort()
      const start = opts.cursor ? Number(opts.cursor) : 0
      const page = names.slice(start, start + Math.min(opts.limit ?? 1000, pageSize))
      const hasMore = start + page.length < names.length
      return {
        blobs: page.map((pathname) => {
          const file = store.files.get(pathname)!
          return {
            pathname,
            size: file.bytes.byteLength,
            uploadedAt: file.uploadedAt,
            url: urlOf(store, pathname),
            downloadUrl: urlOf(store, pathname),
            etag: '',
          }
        }),
        hasMore,
        ...(hasMore ? { cursor: String(start + page.length) } : {}),
      }
    },

    async issueSignedToken(opts) {
      count('issueSignedToken')
      const store = storeOf(opts)
      const validUntil = opts.validUntil ?? now() + 3_600_000
      if (validUntil <= now()) throw new sdk.BlobError('validUntil must be in the future.')
      const grant: Grant = {
        storeId: store.id,
        pathname: opts.pathname ?? '*',
        operations: opts.operations ?? ['get'],
        validUntil,
        ...(opts.maximumSizeInBytes !== undefined ? { maximumSizeInBytes: opts.maximumSizeInBytes } : {}),
        ...(opts.allowedContentTypes ? { allowedContentTypes: opts.allowedContentTypes } : {}),
      }
      const delegationToken = `${base64url(JSON.stringify(grant))}.${base64url(`sig-${store.secret}`)}`
      issued.set(delegationToken, grant)
      return { delegationToken, clientSigningToken: `client-${store.secret}`, validUntil }
    },

    async presignUrl(token, opts) {
      count('presignUrl')
      const result = await sdk.presignUrl(token, opts)
      signed.add(result.presignedUrl)
      return result
    },
  }

  /** The grant behind a presigned URL, checked as Blob checks it. */
  function grantOf(url: URL, operation: string): Grant | Response {
    const token = url.searchParams.get('vercel-blob-delegation') ?? ''
    const grant = issued.get(token)
    if (!grant || !signed.has(url.toString())) return new Response('bad signature', { status: 403 })
    if (!grant.operations.includes(operation)) return new Response('operation not allowed', { status: 403 })
    const until = Number(url.searchParams.get('vercel-blob-valid-until') ?? grant.validUntil)
    if (now() > Math.min(until, grant.validUntil)) return new Response('expired', { status: 403 })
    return grant
  }

  return {
    client,
    calls,
    createStore(id, access) {
      const secret = `secret${stores.size}`
      stores.set(id, { id, access, files: new Map(), secret })
      return `vercel_blob_rw_${id}_${secret}`
    },
    files: (storeId) => stores.get(storeId)!.files,
    upload(rawUrl, init) {
      const url = new URL(rawUrl)
      if (init.method !== 'PUT') return new Response('method', { status: 405 })
      const grant = grantOf(url, 'put')
      if (grant instanceof Response) return grant
      const pathname = url.searchParams.get('pathname') ?? ''
      if (grant.pathname !== '*' && grant.pathname !== pathname)
        return new Response('pathname does not match', { status: 403 })
      const store = stores.get(grant.storeId)!
      const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]))
      if (headers['x-vercel-blob-store-id'] !== store.id) return new Response('store id', { status: 400 })
      if (headers['x-vercel-blob-access'] !== store.access) return new Response('access', { status: 400 })
      if (!headers['x-api-version']) return new Response('api version', { status: 400 })
      const type = headers['x-content-type'] ?? 'application/octet-stream'
      if (grant.allowedContentTypes && !grant.allowedContentTypes.includes(type))
        return new Response('content type not allowed', { status: 400 })
      const max = Number(
        url.searchParams.get('vercel-blob-maximum-size-in-bytes') ?? grant.maximumSizeInBytes,
      )
      if (Number.isFinite(max) && init.body.byteLength > max)
        return new Response('too large', { status: 400 })
      const overwrite = url.searchParams.get('vercel-blob-allow-overwrite') === '1'
      try {
        const age = url.searchParams.get('vercel-blob-cache-control-max-age')
        const result = save(
          store,
          pathname,
          {
            bytes: new Uint8Array(init.body),
            contentType: type,
            cacheControlMaxAge: age ? Number(age) : undefined,
          },
          overwrite,
        )
        return Response.json(result)
      } catch (error) {
        return new Response((error as Error).message, { status: 409 })
      }
    },
    fetch(rawUrl) {
      const url = new URL(rawUrl)
      const grant = grantOf(url, 'get')
      if (grant instanceof Response) return grant
      const store = stores.get(grant.storeId)!
      if (!url.hostname.startsWith(`${store.id.toLowerCase()}.`)) return new Response('host', { status: 400 })
      const pathname = decodeURIComponent(url.pathname.slice(1))
      if (grant.pathname !== '*' && grant.pathname !== pathname) return new Response('scope', { status: 403 })
      const file = store.files.get(pathname)
      if (!file) return new Response('not found', { status: 404 })
      return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
        headers: { 'content-type': file.contentType },
      })
    },
  }
}
