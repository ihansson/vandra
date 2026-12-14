/**
 * The server half of a plugin (spec section 08): auth, access rules, hooks and
 * operations. It is wired in `vandra.config.ts` and may read secrets. The
 * schema half is `defineSchemaPlugin` and the Studio half is
 * `defineStudioPlugin`. The halves of one plugin share a `name`.
 */
import type { Actor, ActorProfile } from '../document.js'
import { VandraError } from '../errors.js'
import type { AccessPolicy } from '../operations/access.js'
import type { Core, OperationHooks } from '../operations/core.js'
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
/** Every plugin route lives under this path, so it can never shadow the API, MCP or the Studio. */
export const AUTH_ROUTE_ROOT = '/auth/'

/** What a plugin's auth functions and routes are given besides the request. */
export interface PluginContext {
  /** The core instance. Call operations with an explicit actor, such as `pluginActor(name)`. */
  readonly core: Core
  readonly mode: HostMode
  /**
   * The path the request matched, relative to where the server is mounted.
   * Only set for routes.
   */
  readonly path?: string
}

export type RouteHandler = (request: Request, context: PluginContext) => Response | Promise<Response>

export interface AuthProvider {
  /** A login the Studio offers as a button. Leave out for header-only auth such as tokens. */
  login?: { label: string; start: string }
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
  access?: AccessPolicy
  hooks?: OperationHooks | readonly OperationHooks[]
  operations?: readonly AnyOperation[]
}

/** A checked, frozen server plugin. */
export interface ServerPlugin {
  readonly name: string
  readonly prefix: string | undefined
  readonly schema: { readonly import: string } | undefined
  readonly auth: AuthProvider | undefined
  readonly access: AccessPolicy | undefined
  readonly hooks: readonly OperationHooks[]
  readonly operations: readonly AnyOperation[]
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

function checkRoutePath(plugin: string, what: string, path: unknown): void {
  if (typeof path !== 'string' || !path.startsWith(AUTH_ROUTE_ROOT) || path.length <= AUTH_ROUTE_ROOT.length)
    invalid(plugin, `${what} "${String(path)}" must be a path under "${AUTH_ROUTE_ROOT}".`)
  if (
    /[?#\s]/.test(path as string) ||
    (path as string).split('/').some((part) => part === '..' || part === '.')
  )
    invalid(plugin, `${what} "${path}" must be a plain path with no query, fragment or dot segments.`)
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
  if (auth !== undefined) {
    if (typeof auth.authenticate !== 'function') invalid(name, '"auth.authenticate" must be a function.')
    for (const [path, handler] of Object.entries(auth.routes ?? {})) {
      checkRoutePath(name, 'the route', path)
      if (typeof handler !== 'function') invalid(name, `the route "${path}" needs a handler function.`)
    }
    if (auth.login !== undefined) {
      if (typeof auth.login.label !== 'string' || !auth.login.label.trim())
        invalid(name, '"auth.login.label" must be the text of the sign-in button.')
      checkRoutePath(name, 'the login start', auth.login.start)
      if (!Object.hasOwn(auth.routes ?? {}, auth.login.start))
        invalid(name, `the login starts at "${auth.login.start}", which is not one of its routes.`)
    }
  }

  return Object.freeze({
    name,
    prefix: def.prefix,
    schema: def.schema ? Object.freeze({ import: def.schema.import }) : undefined,
    auth,
    access: def.access ? { ...def.access, name: def.access.name ?? name } : undefined,
    hooks: Object.freeze(hooks),
    operations: Object.freeze(operations),
    '~vandra': 'plugin' as const,
  })
}
