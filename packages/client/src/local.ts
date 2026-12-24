/**
 * The in-process transport over a server config. Loaded with a dynamic
 * import, so that a browser bundle that only talks HTTP does not carry the
 * plugin host, operations, validation and query engine.
 */
import { type AnyConfig, type ConfigInput, createHost } from '@vandracms/core'
import type { InProcessSetup } from './in-process.js'
import { coreTransport, type Transport } from './transport.js'

export function configTransport(config: AnyConfig | ConfigInput, setup: InProcessSetup): Transport {
  const host = createHost(config, {
    mode: setup.mode,
    ...(setup.localActor ? { localActor: setup.localActor } : {}),
  })
  return {
    ...coreTransport(host.core, setup.actor ? { actor: setup.actor } : {}),
    close: () => host.close(),
  }
}
