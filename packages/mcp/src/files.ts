/**
 * Upload by reference (spec section 07, "Uploading assets"). Core takes a
 * file's bytes only. Over MCP an agent names the file instead: a path inside
 * the project folder, or an address the server downloads. Both become the
 * `body` of the operation's input here.
 */
import { lookup } from 'node:dns/promises'
import { open, realpath, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { VandraError } from '@vandra/core'

function invalid(message: string, path: string, details?: Record<string, unknown>): VandraError {
  return new VandraError('validation', message, { path: [path], ...(details ? { details } : {}) })
}

function tooLarge(size: number, limit: number, path: string): VandraError {
  return invalid(`The file is larger than the limit of ${limit} bytes.`, path, { size, limit })
}

export interface LoadedFile {
  bytes: Uint8Array
  /** The file's own name, for when the call left `filename` out. */
  filename: string
  mimeType?: string
}

/**
 * Read a file inside `root`. The path may be relative to `root` or absolute.
 * Links are followed before the check, so a link inside the folder that
 * points outside it is refused. Hidden files and folders are refused too.
 */
export async function readProjectFile(root: string, filePath: string, maxSize: number): Promise<LoadedFile> {
  const base = await realpath(root)
  let target: string
  try {
    target = await realpath(isAbsolute(filePath) ? filePath : resolve(base, filePath))
  } catch {
    throw new VandraError('not_found', `There is no file at "${filePath}".`, { path: ['filePath'] })
  }
  const inside = relative(base, target)
  if (inside === '' || inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside))
    throw invalid(
      `"${filePath}" is outside the project folder ${base}. Only files inside it can be uploaded.`,
      'filePath',
      {
        root: base,
      },
    )
  if (inside.split(sep).some((segment) => segment.startsWith('.')))
    throw invalid(
      `"${filePath}" is a hidden file or inside a hidden folder, such as .env or .git. These are never uploaded, because asset folders are often public.`,
      'filePath',
    )
  const info = await stat(target)
  if (!info.isFile()) throw invalid(`"${filePath}" is not a file.`, 'filePath')
  if (info.size > maxSize) throw tooLarge(info.size, maxSize, 'filePath')

  const handle = await open(target, 'r')
  try {
    const bytes = new Uint8Array(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return { bytes: bytes.subarray(0, offset), filename: basename(target) }
  } finally {
    await handle.close()
  }
}

/** Whether an IP address is loopback, private, link-local or otherwise not on the public internet. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    )
  }
  if (version === 6) {
    const lower = address.toLowerCase()
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1]!)
    return (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      /^fe[89ab]/.test(lower) ||
      lower.startsWith('ff')
    )
  }
  return true
}

async function checkPublic(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address)
  if (addresses.length === 0 || addresses.some(isPrivateAddress))
    throw invalid(`${url.host} is not a public address. Only public addresses can be downloaded.`, 'url')
}

export interface DownloadOptions {
  maxSize: number
  /** Allow loopback and private network addresses. True for a local project. */
  allowPrivate: boolean
  timeoutMs?: number
  fetch?: typeof fetch
}

const MAX_REDIRECTS = 5

/** Download a file over http or https, stopping as soon as it passes the size limit. */
export async function downloadFile(address: string, options: DownloadOptions): Promise<LoadedFile> {
  const doFetch = options.fetch ?? fetch
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw invalid(`"${address}" is not an address.`, 'url')
  }
  const signal = AbortSignal.timeout(options.timeoutMs ?? 30_000)
  let response: Response
  for (let redirects = 0; ; redirects++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw invalid(`Only http and https addresses can be downloaded, not ${url.protocol}`, 'url')
    if (url.username || url.password)
      throw invalid('An address with a user name or password is refused.', 'url')
    if (!options.allowPrivate) await checkPublic(url)
    try {
      response = await doFetch(url, { redirect: 'manual', signal })
    } catch (error) {
      throw new VandraError('validation', `Downloading ${url.href} failed: ${(error as Error).message}`, {
        path: ['url'],
      })
    }
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => {})
      if (redirects >= MAX_REDIRECTS)
        throw invalid(`${address} redirects more than ${MAX_REDIRECTS} times.`, 'url')
      url = new URL(location, url)
      continue
    }
    break
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw invalid(`Downloading ${url.href} returned HTTP ${response.status}.`, 'url', {
      status: response.status,
    })
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > options.maxSize) {
    await response.body?.cancel().catch(() => {})
    throw tooLarge(declared, options.maxSize, 'url')
  }

  const parts: Uint8Array[] = []
  let length = 0
  if (response.body) {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > options.maxSize) {
        await reader.cancel().catch(() => {})
        throw tooLarge(length, options.maxSize, 'url')
      }
      parts.push(value)
    }
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }

  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  const fromHeader = response.headers
    .get('content-disposition')
    ?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1]
  const fromPath = decodeURIComponent(url.pathname.split('/').pop() ?? '')
  const filename = (fromHeader ? decodeURIComponent(fromHeader) : fromPath) || 'download'
  return { bytes, filename, ...(mimeType && mimeType !== 'application/octet-stream' ? { mimeType } : {}) }
}
