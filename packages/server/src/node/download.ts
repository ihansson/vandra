/**
 * The download for upload by URL on Node. The address is checked inside the
 * socket's DNS lookup, so the address that is checked is the one that is
 * connected to. Checking first and then calling `fetch` would let a name
 * resolve to a public address for the check and a private one for the
 * request (DNS rebinding).
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import type { LookupFunction } from 'node:net'
import { ipVersion, isPrivateAddress } from '../addresses.js'
import {
  checkHop,
  DEFAULT_DOWNLOAD_TIMEOUT,
  DEFAULT_MAX_REDIRECTS,
  type Downloader,
  describe,
  parseUrl,
  readLimited,
  refused,
  resolvedPrivate,
  tooLarge,
} from '../download.js'
import { HttpError } from '../respond.js'

/** Download a file with Node's HTTP client, checking every address it connects to. */
export const downloadUrl: Downloader = async (input, options) => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  let url = parseUrl(input)

  const lookup: LookupFunction = (hostname, lookupOptions, callback) => {
    dnsLookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0)
      const list = addresses as LookupAddress[]
      if (
        !options.allowPrivate &&
        (list.length === 0 || list.some((entry) => isPrivateAddress(entry.address)))
      )
        return callback(resolvedPrivate(hostname) as unknown as NodeJS.ErrnoException, '', 0)
      if (lookupOptions.all) callback(null, list as never)
      else callback(null, list[0]!.address, list[0]!.family)
    })
  }

  for (let hop = 0; ; hop++) {
    checkHop(url, options)
    const literal = ipVersion(url.hostname) !== 0
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const get = url.protocol === 'https:' ? httpsGet : httpGet
      const request = get(
        url,
        { ...(literal ? {} : { lookup }), timeout: timeoutMs, headers: { 'user-agent': 'vandra' } },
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
      throw tooLarge(declared, options.maxSize)
    }
    const bytes = await readLimited(response as AsyncIterable<Uint8Array>, options.maxSize)
    return {
      bytes,
      ...describe(url, response.headers['content-type'], response.headers['content-disposition']),
    }
  }
}
