/**
 * A `PluginContext` for testing a plugin's route or auth function on its
 * own, without a host. It has no vitest in it, so any test runner can use it.
 *
 * ```ts
 * import { testPluginContext } from '@vandracms/connector-testkit/plugins'
 * const context = testPluginContext({ core, actor: editor, path: '/plugins/seo/report' })
 * const response = await plugin.routes['/plugins/seo/report']!(request, context)
 * ```
 */
import {
  type Actor,
  ANONYMOUS_ACTOR,
  type Core,
  type HostMode,
  type PluginContext,
  type WaitUntil,
} from '@vandracms/core'

export interface TestPluginContextOptions {
  core: Core
  /** Default `local`. */
  mode?: HostMode
  /**
   * What `authenticate` answers: an actor, or a function of the request.
   * Default the anonymous actor.
   */
  actor?: Actor | ((request: Request) => Actor | Promise<Actor>)
  path?: string
  rest?: string
  /** Collects what the route hands to `waitUntil`. Default: the promise runs on. */
  waitUntil?: WaitUntil
}

export function testPluginContext(options: TestPluginContextOptions): PluginContext {
  const actor = options.actor ?? ANONYMOUS_ACTOR
  return Object.freeze({
    core: options.core,
    mode: options.mode ?? 'local',
    authenticate: async (request: Request) => (typeof actor === 'function' ? actor(request) : actor),
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.rest !== undefined ? { rest: options.rest } : {}),
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  })
}
