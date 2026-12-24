/**
 * Upload by URL (spec section 07): the server downloads the file. Only public
 * addresses are fetched unless the project opts in with
 * `uploads.allowPrivateUrls`, and a size limit applies (section 10), so an
 * editor or an agent cannot use the server to reach its own network.
 *
 * Two downloaders share the rules here. `downloadUrl` in
 * `@vandracms/server/node` checks the address inside the socket's DNS lookup,
 * so the address checked is the one connected to. That is the one to use on
 * Node, and `serve` and `@vandracms/mcp` use it. `fetchDownload` below runs
 * anywhere, but `fetch` cannot say which address it connects to: it refuses
 * private IP literals and local names, and cannot stop a public name that
 * resolves to a private address.
 */
import { ipVersion, isPrivateAddress } from './addresses.js'
import { HttpError } from './respond.js'

export interface DownloadOptions {
  /** Bytes. Larger files fail with a validation error. */
  maxSize: number
  /** Allow loopback, private and link-local addresses. Only when the project opts in. */
  allowPrivate: boolean
  timeoutMs?: number
  maxRedirects?: number
}

export interface Downloaded {
  bytes: Uint8Array
  /** From the response's `Content-Type`, when it sent one other than `application/octet-stream`. */
  mimeType?: string
  /** From `Content-Disposition`, else the last path segment of the final URL, when there is one. */
  filename?: string
}

export type Downloader = (url: string, options: DownloadOptions) => Promise<Downloaded>

export const DEFAULT_DOWNLOAD_TIMEOUT = 30_000
export const DEFAULT_MAX_REDIRECTS = 5

export function refused(message: string): HttpError {
  return new HttpError(400, 'validation', message, { path: ['url'] })
}

export function tooLarge(size: number | undefined, limit: number): HttpError {
  return refused(
    size === undefined
      ? `The file is larger than the limit of ${limit} bytes.`
      : `The file is ${size} bytes, more than the limit of ${limit}.`,
  )
}

export function parseUrl(input: string): URL {
  try {
    return new URL(input)
  } catch {
    throw refused(`"${input}" is not a URL.`)
  }
}

const OPT_IN =
  'Only files on the internet can be downloaded, unless the project sets uploads.allowPrivateUrls.'

/** The checks every hop gets before it is requested. */
export function checkHop(url: URL, options: DownloadOptions): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw refused('Only http and https URLs can be downloaded.')
  if (url.username || url.password) throw refused('A URL with a user name or password cannot be downloaded.')
  if (options.allowPrivate) return
  // A trailing dot names the same host.
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
  const local =
    ipVersion(host) !== 0 ? isPrivateAddress(host) : host === 'localhost' || host.endsWith('.localhost')
  if (local) throw refused(`${url.hostname} is not a public address. ${OPT_IN}`)
}

/** The refusal for a name that resolved to a private address. */
export function resolvedPrivate(hostname: string): HttpError {
  return refused(`${hostname} resolves to a private address. ${OPT_IN}`)
}

/** The file name and type a response gives for a URL. */
export function describe(
  url: URL,
  contentType: string | null | undefined,
  disposition: string | null | undefined,
): Omit<Downloaded, 'bytes'> {
  const type = contentType?.split(';')[0]?.trim().toLowerCase()
  const fromHeader = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1]
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text)
    } catch {
      return text
    }
  }
  const filename = (fromHeader ? decode(fromHeader) : decode(url.pathname.split('/').pop() ?? '')).trim()
  return {
    ...(type && type !== 'application/octet-stream' ? { mimeType: type } : {}),
    ...(filename ? { filename } : {}),
  }
}

/** Read a body, stopping as soon as it passes the limit. Breaking out of the loop closes the source. */
export async function readLimited(chunks: AsyncIterable<Uint8Array>, limit: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.byteLength
    if (size > limit) throw tooLarge(undefined, limit)
    parts.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    // Stops the download when the reader gave up early. Harmless once done.
    await reader.cancel().catch(() => {})
  }
}

/**
 * Download with `fetch`, for runtimes without `node:http`. It cannot pin the
 * address it connects to, so a public name that resolves to a private
 * address is not caught. On Node, use `downloadUrl` from `@vandracms/server/node`.
 */
export function fetchDownload(fetcher: typeof fetch = fetch): Downloader {
  return async (input, options) => {
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
    const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT)
    let url = parseUrl(input)
    for (let hop = 0; ; hop++) {
      checkHop(url, options)
      let response: Response
      try {
        response = await fetcher(url, { redirect: 'manual', signal, headers: { 'user-agent': 'vandra' } })
      } catch (error) {
        throw refused(`The file could not be downloaded: ${(error as Error).message}`)
      }
      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => {})
        if (hop >= maxRedirects) throw refused('The download was redirected too many times.')
        url = new URL(location, url)
        continue
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw refused(`The file could not be downloaded: the server answered ${response.status}.`)
      }
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > options.maxSize) {
        await response.body?.cancel().catch(() => {})
        throw tooLarge(declared, options.maxSize)
      }
      const bytes = response.body
        ? await readLimited(chunksOf(response.body), options.maxSize)
        : new Uint8Array()
      return {
        bytes,
        ...describe(url, response.headers.get('content-type'), response.headers.get('content-disposition')),
      }
    }
  }
}
