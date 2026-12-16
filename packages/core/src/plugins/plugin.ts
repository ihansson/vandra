/**
 * The server half of a plugin (spec section 08): auth, access rules, hooks and
 * operations. It is wired in `vandra.config.ts` and may read secrets. The
 * schema half is `defineSchemaPlugin` and the Studio half is
 * `defineStudioPlugin`. The halves of one plugin share a `name`.
 */
import type { Actor, ActorProfile } from '../document.js'
import { VandraError } from '../errors.js'
import type { AccessPolicy } from '../operations/access.js'
import type { Core, OperationHooks, WaitUntil } from '../operations/core.js'
import { type AnyOperation, type HostMode, OPERATION_NAME_PATTERN } from '../operations/define.js'

/** Prefixes no plugin may reserve. */
export const CORE_PREFIXES: readonly string[] = [
  'documents',
  'assets',
  'actors',
  'schema',
  'system',
  'vandra',
]

export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
export const PLUGIN_PREFIX_PATTERN = /^[a-z][a-zA-Z0-9]*$/
/** Login routes live under this path, so they can never shadow the API, MCP or the Studio. */
export const AUTH_ROUTE_ROOT = '/auth/'
/**
 * Every other plugin route lives under `/plugins/<plugin name>/`, such as
 * `/plugins/graphql/` or `/plugins/webhooks/receive`, for the same reason.
 */
export const PLUGIN_ROUTE_ROOT = '/plugins/'
/** A route path that ends in this matches every path below it. */
export const ROUTE_WILDCARD = '/*'

/** The paths a plugin route may use: under `/auth/`, or under `/plugins/<name>/`. */
export function pluginRouteRoots(plugin: string): string[] {
  return [AUTH_ROUTE_ROOT, `${PLUGIN_ROUTE_ROOT}${plugin}/`]
}

/** What a plugin's auth functions and routes are given besides the request. */
export interface PluginContext {
  /** The core instance. Call operations with an explicit actor, such as `pluginActor(name)`. */
  readonly core: Core
  readonly mode: HostMode
  /**
   * The path of the request, relative to where the server is mounted. Only
   * set for routes. For a wildcard route this is the whole path, and `rest`
   * is the part below the route's own path.
   */
  readonly path?: string
  /** For a wildcard route, the path below it, starting with `/`, or `''` for the route's own path. */
  readonly rest?: string
  /**
   * Keep work going after the response. Only set for routes: the server
   * passes the platform's own `waitUntil`, and without one the promise runs on.
   */
  readonly waitUntil?: WaitUntil
  /**
   * The actor for a request, exactly as the server finds it for an operation:
   * auth plugins in order, then the local or anonymous actor. A route that
   * runs operations, such as a GraphQL endpoint, calls this and passes the
   * actor on. The host has already applied the Origin rule: a request that
   * changes something on a cookie comes from an allowed origin.
   */
  authenticate(request: Request): Promise<Actor>
}

export type RouteHandler = (request: Request, context: PluginContext) => Response | Promise<Response>

export interface AuthProvider {
  /**
   * A login the Studio offers as a button. Leave out for header-only auth such
   * as tokens. `logout` is the route that ends the session when it is sent a
   * POST; the Studio's account menu offers "Sign out" when a login names one.
   */
  login?: { label: string; start: string; logout?: string }
  /** Exact paths under `/auth/`, each handled for every HTTP method. */
  routes?: Record<string, RouteHandler>
  /**
   * Turn a request into an actor. Return `null` to let the next auth plugin
   * try. Throw an `unauthenticated` error to reject credentials that are
   * present but wrong, which stops the chain.
   */
  authenticate(request: Request, context: PluginContext): Actor | null | Promise<Actor | null>
  /** Names and avatars for stored actor ids. Leave out the ids this plugin does not know. */
  resolveActors?(ids: string[], context: PluginContext): ActorProfile[] | Promise<ActorProfile[]>
}

export interface PluginDef {
  /** Lowercase words joined by hyphens, such as `auth-github`. Shared by all halves of the plugin. */
  name: string
  /**
   * The one prefix this plugin reserves for its operations and types. Needed
   * as soon as the plugin has operations. The schema half of the same plugin
   * uses the same prefix.
   */
  prefix?: string
  /**
   * Set when this half cannot work without the plugin's schema half. `import`
   * is the line to add to `schema.ts`, which the startup error quotes.
   */
  schema?: { import: string }
  auth?: AuthProvider
  /**
   * HTTP routes that are not logins, such as a GraphQL endpoint or a webhook
   * receiver. Each path is under `/plugins/<name>/` (or `/auth/`), matches
   * exactly and answers every HTTP method. A path ending in `/*` also matches
   * every path below it.
   */
  routes?: Record<string, RouteHandler>
  access?: AccessPolicy
  hooks?: OperationHooks | readonly OperationHooks[]
  operations?: readonly AnyOperation[]
  /**
   * Runs once when the host is built, after every plugin's operations, hooks
   * and access rules are in place. For checks that need the whole config,
   * such as that every permission a role names exists. Throw (an
   * `invalid_schema` error that says what to change) to refuse to start. It
   * must not return a promise: startup does not wait.
   */
  setup?(context: PluginSetupContext): void
}

/** What a plugin's `setup` is given. */
export interface PluginSetupContext {
  readonly core: Core
  readonly mode: HostMode
  /** Every server plugin in the config, in order, this one included. */
  readonly plugins: readonly ServerPlugin[]
}

/** A checked, frozen server plugin. */
export interface ServerPlugin {
  readonly name: string
  readonly prefix: string | undefined
  readonly schema: { readonly import: string } | undefined
  readonly auth: AuthProvider | undefined
  /** Every route of the plugin, its login routes included, by path. */
  readonly routes: Readonly<Record<string, RouteHandler>>
  readonly access: AccessPolicy | undefined
  readonly hooks: readonly OperationHooks[]
  readonly operations: readonly AnyOperation[]
  readonly setup: ((context: PluginSetupContext) => void) | undefined
  /** Marks the value as made by `definePlugin`. */
  readonly '~vandra': 'plugin'
}

/** The actor a plugin uses for its own writes, such as storing an account. */
export function pluginActor(plugin: string): Actor {
  return { id: `system:${plugin}`, kind: 'system', name: plugin, claims: {} }
}

export function isServerPlugin(value: unknown): value is ServerPlugin {
  return typeof value === 'object' && value !== null && (value as ServerPlugin)['~vandra'] === 'plugin'
}

function invalid(plugin: string, message: string): never {
  throw new VandraError('invalid_schema', `Plugin "${plugin}": ${message}`)
}

function checkRoutePath(plugin: string, what: string, path: unknown, roots: readonly string[]): void {
  const text = String(path)
  const bare = text.endsWith(ROUTE_WILDCARD) ? text.slice(0, -1) : text
  // `/auth/` itself is no route, but a plugin's own root, `/plugins/<name>`, is.
  const fits = (root: string) =>
    root === AUTH_ROUTE_ROOT
      ? bare.startsWith(root) && (bare.length > root.length || bare !== text)
      : bare.startsWith(root) || bare === root.slice(0, -1)
  if (typeof path !== 'string' || !roots.some(fits))
    invalid(plugin, `${what} "${text}" must be a path under ${roots.map((r) => `"${r}"`).join(' or ')}.`)
  const inner = bare.slice(1, bare.endsWith('/') ? -1 : undefined)
  if (/[?#\s*]/.test(bare) || inner.split('/').some((part) => part === '..' || part === '.' || part === ''))
    invalid(plugin, `${what} "${text}" must be a plain path with no query, fragment, empty or dot segments.`)
}

/** Define the server half of a plugin. Everything that can be checked without the rest of the config is checked here. */
export function definePlugin(def: PluginDef): ServerPlugin {
  const name = def.name
  if (typeof name !== 'string' || !PLUGIN_NAME_PATTERN.test(name))
    throw new VandraError(
      'invalid_schema',
      `"${String(name)}" is not a valid plugin name. Use lowercase words joined by hyphens, such as "auth-github".`,
    )

  if (def.prefix !== undefined) {
    if (!PLUGIN_PREFIX_PATTERN.test(def.prefix))
      invalid(
        name,
        `the prefix "${def.prefix}" must be letters and digits, starting with a lowercase letter.`,
      )
    if (CORE_PREFIXES.includes(def.prefix)) invalid(name, `the prefix "${def.prefix}" belongs to core.`)
  }

  if (def.schema !== undefined && (typeof def.schema.import !== 'string' || !def.schema.import.trim()))
    invalid(name, '"schema.import" must be the import line to add to schema.ts.')

  const operations = [...(def.operations ?? [])]
  for (const operation of operations) {
    if (!OPERATION_NAME_PATTERN.test(operation.name))
      invalid(name, `"${operation.name}" is not a valid operation name.`)
    if (def.prefix === undefined)
      invalid(name, `it defines the operation "${operation.name}", so it must reserve a "prefix".`)
    if (!operation.name.startsWith(`${def.prefix}.`))
      invalid(name, `the operation "${operation.name}" must start with the plugin's prefix "${def.prefix}.".`)
  }

  const hooks = (
    def.hooks === undefined ? [] : Array.isArray(def.hooks) ? def.hooks : [def.hooks as OperationHooks]
  ).map((hook) => Object.freeze({ ...hook, name: hook.name ?? name }))

  const auth = def.auth
  const routes: Record<string, RouteHandler> = {}
  const addRoute = (path: string, handler: unknown, roots: readonly string[]) => {
    checkRoutePath(name, 'the route', path, roots)
    if (typeof handler !== 'function') invalid(name, `the route "${path}" needs a handler function.`)
    if (Object.hasOwn(routes, path)) invalid(name, `the route "${path}" is defined twice.`)
    routes[path] = handler as RouteHandler
  }
  if (auth !== undefined) {
    if (typeof auth.authenticate !== 'function') invalid(name, '"auth.authenticate" must be a function.')
    for (const [path, handler] of Object.entries(auth.routes ?? {}))
      addRoute(path, handler, [AUTH_ROUTE_ROOT])
    if (auth.login !== undefined) {
      if (typeof auth.login.label !== 'string' || !auth.login.label.trim())
        invalid(name, '"auth.login.label" must be the text of the sign-in button.')
      checkRoutePath(name, 'the login start', auth.login.start, [AUTH_ROUTE_ROOT])
      if (!Object.hasOwn(auth.routes ?? {}, auth.login.start))
        invalid(name, `the login starts at "${auth.login.start}", which is not one of its routes.`)
      if (auth.login.start.endsWith(ROUTE_WILDCARD))
        invalid(name, `the login start "${auth.login.start}" must be a plain path, not a wildcard.`)
      const { logout } = auth.login
      if (logout !== undefined) {
        checkRoutePath(name, 'the logout', logout, [AUTH_ROUTE_ROOT])
        if (!Object.hasOwn(auth.routes ?? {}, logout) || logout.endsWith(ROUTE_WILDCARD))
          invalid(name, `the logout is at "${logout}", which is not one of its plain routes.`)
      }
    }
  }
  for (const [path, handler] of Object.entries(def.routes ?? {}))
    addRoute(path, handler, pluginRouteRoots(name))
  if (def.setup !== undefined && typeof def.setup !== 'function') invalid(name, '"setup" must be a function.')

  return Object.freeze({
    name,
    prefix: def.prefix,
    schema: def.schema ? Object.freeze({ import: def.schema.import }) : undefined,
    auth,
    routes: Object.freeze(routes),
    access: def.access ? { ...def.access, name: def.access.name ?? name } : undefined,
    hooks: Object.freeze(hooks),
    operations: Object.freeze(operations),
    setup: def.setup,
    '~vandra': 'plugin' as const,
  })
}
