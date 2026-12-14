/**
 * Upload by URL (spec section 07): the server downloads the file. A hosted
 * server only fetches public addresses and enforces a size limit (section
 * 10), so an editor cannot use it to reach the server's own network.
 *
 * The address is checked inside the socket's DNS lookup, so the address
 * that is checked is the one that is connected to. Checking first and then
 * calling `fetch` would let a name resolve to a public address for the check
 * and a private one for the request. That needs `node:http`, which is loaded
 * only when a download happens.
 */
import { HttpError } from './respond.js'

export interface DownloadOptions {
  /** Bytes. Larger files fail with a validation error. */
  maxSize: number
  /** Allow loopback, private and link-local addresses. Only a local server does. */
  allowPrivate: boolean
  timeoutMs?: number
  maxRedirects?: number
}

export interface Downloaded {
  bytes: Uint8Array
  /** From the response's `Content-Type`, when it sent one. */
  mimeType?: string
  /** The last path segment of the final URL, when it has one. */
  filename?: string
}

export type Downloader = (url: string, options: DownloadOptions) => Promise<Downloaded>

function refused(message: string): HttpError {
  return new HttpError(400, 'validation', message, { details: { path: ['url'] } })
}

type BlockList = import('node:net').BlockList

let blocked: BlockList | undefined
async function blockList(): Promise<BlockList> {
  if (blocked) return blocked
  const { BlockList } = await import('node:net')
  const list = new BlockList()
  for (const [net, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const)
    list.addSubnet(net, prefix, 'ipv4')
  for (const [net, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['64:ff9b::', 96],
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const)
    list.addSubnet(net, prefix, 'ipv6')
  blocked = list
  return list
}

/** Whether an address is loopback, private, link-local or otherwise not on the public internet. */
export async function isPrivateAddress(address: string): Promise<boolean> {
  const { isIP } = await import('node:net')
  const list = await blockList()
  const family = isIP(address)
  if (family === 4) return list.check(address, 'ipv4')
  if (family !== 6) return true
  const lower = address.toLowerCase()
  // An IPv4 address written as IPv6 is checked as the IPv4 address it is.
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return list.check(mapped[1]!, 'ipv4')
  if (lower.startsWith('::ffff:')) return true
  return list.check(address, 'ipv6')
}

function filenameOf(url: URL): string | undefined {
  const last = url.pathname.split('/').pop()
  if (!last) return undefined
  try {
    return decodeURIComponent(last) || undefined
  } catch {
    return last
  }
}

/** Download a file with Node's HTTP client, checking every address it connects to. */
export const downloadUrl: Downloader = async (input, options) => {
  const http = await import('node:http')
  const https = await import('node:https')
  const dns = await import('node:dns')
  const { isIP } = await import('node:net')
  const timeoutMs = options.timeoutMs ?? 30_000
  const maxRedirects = options.maxRedirects ?? 5

  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw refused(`"${input}" is not a URL.`)
  }

  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw refused('Only http and https URLs can be downloaded.')
    if (url.username || url.password)
      throw refused('A URL with a user name or password cannot be downloaded.')
    const literal = url.hostname.replace(/^\[|\]$/g, '')
    if (isIP(literal) && !options.allowPrivate && (await isPrivateAddress(literal)))
      throw refused(`${url.hostname} is not a public address. This server only downloads from the internet.`)

    const lookup: import('node:net').LookupFunction = (hostname, lookupOptions, callback) => {
      dns.lookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
        if (error) return callback(error, '', 0)
        void (async () => {
          const list = addresses as import('node:dns').LookupAddress[]
          if (!options.allowPrivate)
            for (const entry of list)
              if (await isPrivateAddress(entry.address))
                return callback(
                  refused(
                    `${hostname} resolves to a private address. This server only downloads from the internet.`,
                  ) as unknown as NodeJS.ErrnoException,
                  '',
                  0,
                )
          if (lookupOptions.all) callback(null, list as never)
          else callback(null, list[0]!.address, list[0]!.family)
        })()
      })
    }

    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http
      const request = client.get(
        url,
        { lookup, timeout: timeoutMs, headers: { 'user-agent': 'vandra' } },
        resolve,
      )
      request.on('timeout', () => request.destroy(refused('The download timed out.')))
      request.on('error', reject)
    }).catch((error: unknown) => {
      if (error instanceof HttpError) throw error
      throw refused(`The file could not be downloaded: ${(error as Error).message}`)
    })

    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume()
      if (hop >= maxRedirects) throw refused('The download was redirected too many times.')
      url = new URL(response.headers.location, url)
      continue
    }
    if (status < 200 || status >= 300) {
      response.resume()
      throw refused(`The file could not be downloaded: the server answered ${status}.`)
    }

    const declared = Number(response.headers['content-length'])
    if (Number.isFinite(declared) && declared > options.maxSize) {
      response.destroy()
      throw refused(`The file is ${declared} bytes, more than the limit of ${options.maxSize}.`)
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > options.maxSize) {
        response.destroy()
        throw refused(`The file is larger than the limit of ${options.maxSize} bytes.`)
      }
      chunks.push(chunk)
    }
    const type = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
    const filename = filenameOf(url)
    return {
      bytes: new Uint8Array(Buffer.concat(chunks)),
      ...(type ? { mimeType: type } : {}),
      ...(filename ? { filename } : {}),
    }
  }
}
