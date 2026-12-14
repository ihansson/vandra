/**
 * The Studio over HTTP: every call goes to the server's operation routes
 * through `@vandra/client`'s transport, so the Studio and a frontend speak to
 * the server in exactly the same way (spec section 08).
 */
import { type HttpTransportOptions, httpTransport } from '@vandra/client'
import { type StudioAdapter, toStudioError } from './adapter.js'

export type HttpAdapterOptions = HttpTransportOptions

export function createHttpAdapter(options: HttpAdapterOptions): StudioAdapter {
  const transport = httpTransport(options)
  return {
    async call(operation, input) {
      try {
        return await transport.call(operation, input)
      } catch (error) {
        throw toStudioError(error)
      }
    },
  }
}
