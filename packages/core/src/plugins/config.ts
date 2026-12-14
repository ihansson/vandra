/**
 * `vandra.config.ts` (spec section 02): the store, the asset store, the server
 * plugins and the few switches the security baseline needs. It is read by the
 * server and the CLI only, never by browser code.
 */

import type { CheckOptions } from '../engine/index.js'
import { VandraError } from '../errors.js'
import type { UploadOptions } from '../operations/assets.js'
import { type PreviewOptions, resolvePreview } from '../operations/preview.js'
import type { AnySchema } from '../schema/schema.js'
import type { AssetStore, DocumentStore } from '../store.js'
import { isServerPlugin, type ServerPlugin } from './plugin.js'

/** A plugin, or a falsy value so a plugin can be switched by environment: `isProd && githubAuth()`. */
export type PluginEntry = ServerPlugin | false | null | undefined

export interface ConfigInput<S extends AnySchema = AnySchema> {
  schema: S
  store: DocumentStore
  assets?: AssetStore
  /** Limits on uploaded files: `maxSize` (default 25 MB) and `maxBase64` (default 256 KB). */
  uploads?: UploadOptions
  /** Server plugins. They run in this order. */
  plugins?: readonly PluginEntry[]
  /**
   * `'none'` lets a hosted server start with no auth plugin. Every request is
   * then anonymous. Leave it out otherwise.
   */
  auth?: 'none'
  /** Whether published content can be read without signing in. Defaults to true. */
  publicRead?: boolean
  /** Origins allowed to make cross-origin and cookie requests. None by default. */
  origins?: readonly string[]
  /** Query limits. */
  query?: CheckOptions
  /**
   * Preview: where each type's documents are shown on the site, and the
   * secret that signs preview links. With it the Studio shows a preview pane.
   */
  preview?: PreviewOptions
}

/** A checked config, as the plugin host, the server and the CLI read it. */
export interface Config<S extends AnySchema = AnySchema> {
  readonly schema: S
  readonly store: DocumentStore
  readonly assets: AssetStore | undefined
  readonly uploads: UploadOptions | undefined
  readonly plugins: readonly ServerPlugin[]
  readonly auth: 'none' | undefined
  readonly publicRead: boolean
  readonly origins: readonly string[]
  readonly query: CheckOptions | undefined
  readonly preview: PreviewOptions | undefined
  readonly '~vandra': 'config'
}

export type AnyConfig = Config<AnySchema>

export function isConfig(value: unknown): value is AnyConfig {
  return typeof value === 'object' && value !== null && (value as AnyConfig)['~vandra'] === 'config'
}

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `vandra.config: ${message}`)
}

/**
 * Check and freeze the project config. It opens nothing and starts nothing,
 * so importing the config file is always safe. What depends on how the server
 * runs is checked by `createHost`.
 */
export function defineConfig<const S extends AnySchema>(input: ConfigInput<S>): Config<S> {
  if (typeof input !== 'object' || input === null) invalid('defineConfig takes an object.')
  if (!input.schema || typeof input.schema.toJSON !== 'function')
    invalid('"schema" must be the value returned by defineSchema.')
  if (!input.store || typeof input.store.write !== 'function' || !input.store.capabilities)
    invalid('"store" must be a document store, such as fsStore({ dir: "./content" }).')
  if (input.assets !== undefined && typeof input.assets.put !== 'function')
    invalid('"assets" must be an asset store, such as fsAssets({ dir: "./public/media" }).')
  if (input.auth !== undefined && input.auth !== 'none')
    invalid('"auth" can only be "none". Logins are added as plugins.')
  if (input.plugins !== undefined && !Array.isArray(input.plugins)) invalid('"plugins" must be an array.')

  const plugins: ServerPlugin[] = []
  for (const entry of input.plugins ?? []) {
    if (entry === false || entry === null || entry === undefined) continue
    if (!isServerPlugin(entry))
      invalid(
        'every entry in "plugins" must come from definePlugin. A schema half belongs in defineSchema({ plugins }) and a Studio half in vandra.studio.ts.',
      )
    plugins.push(entry)
  }

  const origins: string[] = []
  for (const origin of input.origins ?? []) {
    let parsed: URL | undefined
    try {
      parsed = new URL(origin)
    } catch {}
    if (!parsed || parsed.origin !== origin)
      invalid(
        `"${origin}" is not an origin. Write the scheme and host with no path, such as "https://example.com".`,
      )
    origins.push(origin)
  }

  return Object.freeze({
    schema: input.schema,
    store: input.store,
    assets: input.assets,
    uploads: input.uploads,
    plugins: Object.freeze(plugins),
    auth: input.auth,
    publicRead: input.publicRead ?? true,
    origins: Object.freeze(origins),
    query: input.query,
    preview: input.preview ? resolvePreview(input.preview, input.schema).options : undefined,
    '~vandra': 'config' as const,
  })
}
