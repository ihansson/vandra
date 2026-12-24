/**
 * The Studio over HTTP: every call goes to the server's operation routes
 * through `@vandracms/client`'s transport, so the Studio and a frontend speak to
 * the server in exactly the same way (spec section 08).
 */
import { type HttpTransportOptions, httpTransport } from '@vandracms/client'
import { type StudioAdapter, StudioError, toStudioError } from './adapter.js'
import { ChangeFeed } from './events.js'

export type HttpAdapterOptions = HttpTransportOptions

export function createHttpAdapter(options: HttpAdapterOptions): StudioAdapter {
  const transport = httpTransport(options)
  const send = options.fetch ?? globalThis.fetch.bind(globalThis)
  // Login routes are relative to where the server is mounted, like the API's own.
  const base = options.url.endsWith('/') ? options.url : `${options.url}/`
  const resolve = (path: string) =>
    /^https?:\/\//i.test(path)
      ? path
      : new URL(path.replace(/^\/+/, ''), new URL(base, globalThis.location?.href ?? 'http://localhost/'))
          .href
  // The change feed goes with the same token, headers and credentials as every call.
  const feed = new ChangeFeed({
    url: resolve('v1/events'),
    async open(url, init) {
      const headers = new Headers(
        typeof options.headers === 'function' ? await options.headers() : options.headers,
      )
      for (const [name, value] of new Headers(init.headers)) headers.set(name, value)
      const token = typeof options.token === 'function' ? await options.token() : options.token
      if (token) headers.set('Authorization', `Bearer ${token}`)
      return send(url, {
        ...init,
        headers,
        ...(options.credentials ? { credentials: options.credentials } : {}),
      })
    },
  })
  return {
    watch: (listener) => feed.watch(listener),
    async call(operation, input) {
      try {
        return await transport.call(operation, input)
      } catch (error) {
        throw toStudioError(error)
      }
    },
    /**
     * The one request that is not an operation: the file itself, sent to the
     * address `assets.requestUpload` signed for it. That address is the asset
     * store's, so no cookie or token of this server goes with it.
     */
    async transfer(request, file) {
      let response: Response
      try {
        response = await send(request.url, {
          method: request.method,
          headers: request.headers,
          body: file,
          credentials: 'omit',
        })
      } catch (error) {
        throw new StudioError({
          code: 'internal',
          message:
            `The file could not be sent to the asset store. ${error instanceof Error ? error.message : ''}`.trim(),
        })
      }
      if (!response.ok)
        throw new StudioError({
          code: 'internal',
          message: `The asset store refused the file (HTTP ${response.status}).`,
          details: { status: response.status },
        })
      await response.body?.cancel().catch(() => {})
    },
    async logout(path) {
      try {
        const response = await send(resolve(path), { method: 'POST', credentials: 'include' })
        await response.body?.cancel().catch(() => {})
        return response.ok
      } catch {
        return false
      }
    },
    loginUrl: resolve,
  }
}
