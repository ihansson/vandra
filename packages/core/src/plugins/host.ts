/**
 * The plugin host. It takes a config, checks that its plugins fit together,
 * builds the core instance from them and answers the three questions a
 * surface has that are not operations: who is this request, is this path a
 * plugin's route, and what are these actors called.
 *
 * Nothing here is module-level state. Several hosts can share a process.
 */

import { ASSET_PREVIEW_PARAM } from '../asset-urls.js'
import { type Actor, type ActorProfile, SYSTEM_ACTOR } from '../document.js'
import { VandraError } from '../errors.js'
import { type AccessPolicy, ANONYMOUS_ACTOR, defaultAccess, isAnonymous } from '../operations/access.js'
import { type Core, type CoreConfig, createCore, type WaitUntil } from '../operations/core.js'
import type { HostMode, SystemInfo } from '../operations/define.js'
import { PREVIEW_TOKEN_PREFIX } from '../operations/preview.js'
import { type AnyConfig, type ConfigInput, defineConfig, isConfig } from './config.js'
import { checkCookieOrigin, checkLocalOrigin } from './origin.js'
import { type PluginContext, ROUTE_WILDCARD, type RouteHandler, type ServerPlugin } from './plugin.js'

/** The actor of a local server when no auth plugin recognises the request. */
export const LOCAL_ACTOR: Actor = Object.freeze({
  id: 'local',
  kind: 'person',
  name: 'Local user',
  claims: Object.freeze({}),
}) as Actor

export interface HostOptions {
  /**
   * `local` is a server bound to localhost: it needs no auth plugin and a
   * request no plugin recognises runs as the local actor. `hosted` refuses to
   * start without an auth plugin unless the config says `auth: 'none'`.
   * `in-process` is for code that calls core directly with an actor it
   * chooses, such as `createClient({ config })`: it needs no auth plugin, a
   * request is always anonymous, and no server or MCP surface accepts it.
   * Defaults to `hosted`, the strict one.
   */
  mode?: HostMode
  /** The local actor, usually named from git config by the CLI. Its id must be `local` or start with `local:`. */
  localActor?: Actor
  /** Called when a plugin fails somewhere that must not fail the request. Defaults to `console.error`. */
  onPluginError?: (error: unknown, where: { plugin: string; phase: 'resolveActors' }) => void
  /**
   * The server's asset route, such as `/cms/v1/assets/`. `createHandler`
   * sets it when it creates the host. Pass it yourself when one host is shared
   * with a handler mounted under a `basePath`.
   */
  assetRoute?: string
  /** Passed to the core instance. */
  now?: CoreConfig['now']
  generateId?: CoreConfig['generateId']
  onHookError?: CoreConfig['onHookError']
}

/** What a surface passes along with a request to a plugin route. */
export interface RouteOptions {
  /** The platform's `waitUntil` for this request, given to the route as `context.waitUntil`. */
  waitUntil?: WaitUntil
}

export interface Host {
  readonly config: AnyConfig
  readonly mode: HostMode
  /** The core instance, with the plugins' operations, hooks and access rules in place. */
  readonly core: Core
  /** What `system.info` reports, without the actor. */
  readonly info: SystemInfo
  /**
   * The actor for a request. Auth plugins are asked in config order and the
   * first actor wins. With none, the actor is the local actor in local mode
   * and the anonymous actor in hosted mode. Rejects with `unauthenticated`
   * when a plugin refuses the credentials.
   */
  authenticate(request: Request): Promise<Actor>
  /**
   * Answer a plugin route, or `null` when the path is not one. `path` is the
   * request path relative to where the server is mounted, and defaults to the
   * path of the request URL. An exact route wins over a wildcard, and a
   * longer wildcard over a shorter one. Surfaces pass every path under
   * `/auth/` and `/plugins/` here. A request that changes something on a
   * cookie must come from the server's own origin or one in `origins`, as
   * for operations, or this rejects with `forbidden` before the route runs.
   */
  route(request: Request, path?: string, options?: RouteOptions): Promise<Response | null>
  /** Names and avatars for actor ids. Ids nobody knows are left out. */
  resolveActors(ids: readonly string[]): Promise<ActorProfile[]>
  close(): Promise<void>
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', message)
}

function isReservedActorId(id: string): boolean {
  return (
    id === ANONYMOUS_ACTOR.id ||
    id === SYSTEM_ACTOR.id ||
    id.startsWith('system:') ||
    id === LOCAL_ACTOR.id ||
    id.startsWith('local:') ||
    id.startsWith('preview:')
  )
}

function checkActor(plugin: string, value: unknown): Actor {
  const actor = value as Actor
  const ok =
    typeof value === 'object' &&
    value !== null &&
    typeof actor.id === 'string' &&
    actor.id.length > 0 &&
    ['person', 'agent', 'system'].includes(actor.kind) &&
    typeof actor.claims === 'object' &&
    actor.claims !== null
  if (!ok)
    throw new VandraError(
      'internal',
      `The auth plugin "${plugin}" returned something that is not an actor. An actor has an id, a kind and claims.`,
    )
  if (isReservedActorId(actor.id))
    throw new VandraError(
      'internal',
      `The auth plugin "${plugin}" returned the actor id "${actor.id}", which core keeps for itself. Namespace ids by provider, such as "github:1234".`,
    )
  return actor
}

/**
 * The preview token a request carries: as a bearer token, or, on a `GET`, in
 * the `vandra-preview` query parameter, which is how an image in a preview
 * page reaches an unpublished file.
 */
function previewTokenOf(request: Request): string | undefined {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (bearer?.startsWith(PREVIEW_TOKEN_PREFIX)) return bearer
  if (request.method !== 'GET' && request.method !== 'HEAD') return undefined
  const at = request.url.indexOf('?')
  if (at === -1) return undefined
  const param = new URLSearchParams(request.url.slice(at + 1)).get(ASSET_PREVIEW_PARAM)
  return param?.startsWith(PREVIEW_TOKEN_PREFIX) ? param : undefined
}

/** Check that the plugins fit each other and the schema. Throws on the first problem. */
function checkPlugins(config: AnyConfig, mode: HostMode): void {
  const schemaPlugins = new Map(config.schema.plugins.map((plugin) => [plugin.name, plugin]))
  const names = new Set<string>()
  const prefixes = new Map<string, string>()
  const routes = new Map<string, string>()

  for (const plugin of config.plugins) {
    if (names.has(plugin.name)) invalid(`The plugin "${plugin.name}" is listed twice in vandra.config.`)
    names.add(plugin.name)

    const schemaHalf = schemaPlugins.get(plugin.name)
    if (plugin.schema && !schemaHalf)
      invalid(
        `The plugin "${plugin.name}" needs its schema half, which is missing from schema.ts. Add \`${plugin.schema.import}\` and list it under "plugins" in defineSchema.`,
      )
    if (schemaHalf && plugin.prefix !== undefined && schemaHalf.prefix !== plugin.prefix)
      invalid(
        `The plugin "${plugin.name}" reserves the prefix "${plugin.prefix}" on the server and "${schemaHalf.prefix}" in the schema. A plugin reserves one prefix.`,
      )

    if (plugin.prefix !== undefined) {
      const other = prefixes.get(plugin.prefix)
      if (other)
        invalid(`The plugins "${other}" and "${plugin.name}" both reserve the prefix "${plugin.prefix}".`)
      prefixes.set(plugin.prefix, plugin.name)
      const owner = config.schema.plugins.find((p) => p.prefix === plugin.prefix && p.name !== plugin.name)
      if (owner)
        invalid(
          `The plugin "${plugin.name}" reserves the prefix "${plugin.prefix}", which the schema plugin "${owner.name}" already holds.`,
        )
    }

    for (const path of Object.keys(plugin.routes)) {
      const other = routes.get(path)
      if (other) invalid(`The plugins "${other}" and "${plugin.name}" both define the route "${path}".`)
      routes.set(path, plugin.name)
    }
  }

  const authPlugins = config.plugins.filter((plugin) => plugin.auth)
  if (config.auth === 'none' && authPlugins.length)
    invalid(
      `vandra.config sets auth: "none" and also lists the auth plugin "${authPlugins[0]!.name}". Remove one of them.`,
    )
  if (mode === 'hosted' && config.preview && config.preview.secret === undefined)
    invalid(
      'A hosted server needs "preview.secret" to sign preview links. Read one of at least 32 characters from the environment, or remove "preview".',
    )
  if (mode === 'hosted' && config.auth !== 'none' && authPlugins.length === 0)
    invalid(
      'A hosted server needs at least one auth plugin. Add one to "plugins" in vandra.config, or set auth: "none" to run with every request anonymous.',
    )
}

/** The access policies for the core instance: the plugins' own, plus the private-site rule. */
function accessPolicies(config: AnyConfig): AccessPolicy[] | undefined {
  const policies = config.plugins.flatMap((plugin) => (plugin.access ? [plugin.access] : []))
  if (config.publicRead) return policies.length ? policies : undefined
  // Policies combine by intersection, so the private-site rule has to sit
  // beside a policy that grants. When no plugin grants, the default one does.
  if (policies.length === 0) policies.push(defaultAccess())
  else if (!policies.some((policy) => policy.permits))
    policies.push({ name: 'default', permits: defaultAccess().permits! })
  policies.push({ name: 'private', permits: (actor) => !isAnonymous(actor) })
  return policies
}

/**
 * Build the host for a config. Throws an `invalid_schema` error that says
 * what to change when the plugins do not fit together.
 */
export function createHost(configOrInput: AnyConfig | ConfigInput, options: HostOptions = {}): Host {
  const config: AnyConfig = isConfig(configOrInput) ? configOrInput : defineConfig(configOrInput)
  const mode = options.mode ?? 'hosted'
  checkPlugins(config, mode)

  const localActor = options.localActor ?? LOCAL_ACTOR
  if (localActor.id !== LOCAL_ACTOR.id && !localActor.id.startsWith('local:'))
    invalid(`The local actor's id must be "local" or start with "local:", not "${localActor.id}".`)

  const info: SystemInfo = {
    mode,
    publicRead: config.publicRead,
    logins: config.plugins.flatMap((plugin) =>
      plugin.auth?.login ? [{ plugin: plugin.name, ...plugin.auth.login }] : [],
    ),
    plugins: config.plugins.map((plugin) => ({
      name: plugin.name,
      ...(plugin.prefix !== undefined ? { prefix: plugin.prefix } : {}),
    })),
  }

  const access = accessPolicies(config)
  const core = createCore({
    schema: config.schema,
    store: config.store,
    ...(config.assets ? { assets: config.assets } : {}),
    ...(options.assetRoute !== undefined ? { assetRoute: options.assetRoute } : {}),
    ...(config.uploads ? { uploads: config.uploads } : {}),
    ...(access ? { access } : {}),
    hooks: config.plugins.flatMap((plugin) => plugin.hooks),
    operations: config.plugins.flatMap((plugin) => plugin.operations),
    info,
    ...(config.preview ? { preview: config.preview } : {}),
    resolveActors: (ids) => resolveActors(ids),
    ...(config.query ? { query: config.query } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.generateId ? { generateId: options.generateId } : {}),
    ...(options.onHookError ? { onHookError: options.onHookError } : {}),
  })

  const context: PluginContext = Object.freeze({
    core,
    mode,
    authenticate: (request: Request) => authenticate(request),
  })
  for (const plugin of config.plugins) {
    if (!plugin.setup) continue
    const result: unknown = plugin.setup(Object.freeze({ core, mode, plugins: config.plugins }))
    if (
      result !== null &&
      typeof result === 'object' &&
      typeof (result as Promise<unknown>).then === 'function'
    )
      invalid(
        `The plugin "${plugin.name}" returned a promise from setup. Startup does not wait, so setup must be synchronous.`,
      )
  }

  const authPlugins = config.plugins.filter((plugin) => plugin.auth)
  const routes = new Map<string, { plugin: ServerPlugin; handler: RouteHandler }>()
  // Wildcard routes by the path they cover, longest first, so the most specific one wins.
  const wildcards: Array<{ base: string; plugin: ServerPlugin; handler: RouteHandler }> = []
  for (const plugin of config.plugins)
    for (const [path, handler] of Object.entries(plugin.routes)) {
      if (path.endsWith(ROUTE_WILDCARD)) wildcards.push({ base: path.slice(0, -1), plugin, handler })
      else routes.set(path, { plugin, handler })
    }
  wildcards.sort((a, b) => b.base.length - a.base.length)

  async function authenticate(request: Request): Promise<Actor> {
    // A preview token is core's own credential, so no auth plugin is asked about it.
    const token = previewTokenOf(request)
    if (token !== undefined) return core.previewActor(token)
    for (const plugin of authPlugins) {
      const actor = await plugin.auth!.authenticate(request, context)
      if (actor !== null && actor !== undefined) return checkActor(plugin.name, actor)
    }
    return mode === 'local' ? localActor : ANONYMOUS_ACTOR
  }
  const onPluginError =
    options.onPluginError ??
    ((error: unknown, where: { plugin: string; phase: string }) =>
      console.error(`plugin "${where.plugin}" failed in ${where.phase}`, error))

  async function resolveActors(ids: readonly string[]): Promise<ActorProfile[]> {
    const found = new Map<string, ActorProfile>()
    const wanted = [...new Set(ids)]
    for (const id of wanted) {
      if (id === localActor.id && localActor.name) found.set(id, { id, name: localActor.name })
      else if (id.startsWith('system:')) found.set(id, { id, name: id.slice('system:'.length) })
    }
    for (const plugin of authPlugins) {
      const missing = wanted.filter((id) => !found.has(id))
      if (missing.length === 0) break
      if (!plugin.auth!.resolveActors) continue
      try {
        for (const profile of await plugin.auth!.resolveActors(missing, context))
          if (profile && missing.includes(profile.id) && !found.has(profile.id))
            found.set(profile.id, profile)
      } catch (error) {
        // Names are decoration. A provider that is down must not break history.
        onPluginError(error, { plugin: plugin.name, phase: 'resolveActors' })
      }
    }
    return wanted.flatMap((id) => (found.has(id) ? [found.get(id)!] : []))
  }

  // A local server has no session to ride on: everyone who reaches it is the local admin.
  function checkOrigin(request: Request): void {
    checkCookieOrigin(request, config.origins)
    if (mode === 'local') checkLocalOrigin(request, config.origins)
  }

  return {
    config,
    mode,
    core,
    info,
    authenticate,
    async route(request, path = new URL(request.url).pathname, routeOptions = {}) {
      const extra = routeOptions.waitUntil ? { waitUntil: routeOptions.waitUntil } : {}
      const route = routes.get(path)
      if (route) {
        checkOrigin(request)
        return route.handler(request, { ...context, ...extra, path })
      }
      for (const wildcard of wildcards) {
        // `/plugins/graphql/*` covers `/plugins/graphql`, `/plugins/graphql/` and everything below.
        const own = wildcard.base.slice(0, -1)
        if (path !== own && !path.startsWith(wildcard.base)) continue
        const rest = path === own ? '' : path.slice(own.length)
        checkOrigin(request)
        return wildcard.handler(request, { ...context, ...extra, path, rest: rest === '/' ? '' : rest })
      }
      return null
    },
    resolveActors,
    close: () => core.close(),
  }
}
