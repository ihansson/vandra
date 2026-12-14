/**
 * The in-process transport over a server config. Loaded with a dynamic
 * import, so that a browser bundle that only talks HTTP does not carry the
 * plugin host, operations, validation and query engine.
 */
import { type AnyConfig, type ConfigInput, createHost, type HostOptions } from '@vandra/core'
import { type CoreTransportOptions, coreTransport, type Transport } from './transport.js'

export function configTransport(
  config: AnyConfig | ConfigInput,
  options: CoreTransportOptions & { mode?: HostOptions['mode'] } = {},
): Transport {
  // Local by default: in-process code authenticates no requests, and a
  // hosted host would refuse a config without an auth plugin.
  const host = createHost(config, { mode: options.mode ?? 'local' })
  return {
    ...coreTransport(host.core, options.actor ? { actor: options.actor } : {}),
    close: () => host.close(),
  }
}
