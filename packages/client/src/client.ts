/**
 * `createClient` (spec section 05, "One client, every mode"). It takes a
 * `url` to talk HTTP to a running server, or a `config` to run core
 * in-process against the store. The query and write code is the same in both.
 */
import {
  type Actor,
  type AnySchema,
  type BuiltinInput,
  type BuiltinName,
  type BuiltinOutput,
  type Config,
  type ConfigInput,
  type Core,
  createQueryApi,
  type DefaultContext,
  type HostOptions,
  type IsLocalizedType,
  type LocaleForm,
  type LocaleOf,
  type LocaleOptions,
  type OutputContext,
  type Perspective,
  type Query,
  type QueryApi,
  type QueryBuilder,
  type QueryResponse,
  type SingletonName,
} from '@vandra/core'
import { type HttpTransportOptions, httpTransport } from './http.js'
import { inProcessSetup } from './in-process.js'
import { patchBuilder } from './patch-builder.js'
import { SingletonQuery } from './singleton.js'
import { coreTransport, deferredTransport, type Transport } from './transport.js'
import type { ActorsApi, AssetsApi, DocumentsApi, SchemaApi, SystemApi } from './types.js'

/** A default locale for every query: a locale code, or a code with fallback options. */
export type ClientLocale<S extends AnySchema> =
  LocaleOf<S> | { code: LocaleOf<S>; fallback?: readonly LocaleOf<S>[] | false; includeFallback?: boolean }

/** A default locale with `fallback: false`: the requested locale or nothing. */
export type StrictClientLocale<S extends AnySchema> = {
  code: LocaleOf<S>
  fallback: false
  includeFallback?: boolean
}

interface DefaultsOptions<S extends AnySchema> {
  /** Applied to every query and singleton read unless the query sets its own. */
  locale?: ClientLocale<S>
  /** Applied to every query unless the query sets its own. Defaults to `published`. */
  perspective?: Perspective
}

export interface HttpClientOptions<S extends AnySchema> extends HttpTransportOptions, DefaultsOptions<S> {}

export interface ConfigClientOptions<S extends AnySchema> extends DefaultsOptions<S> {
  /** The server config from `defineConfig`. For server-side and build-time code only. */
  config: Config<S> | ConfigInput<S>
  /**
   * Who calls run as. Without one they are anonymous, which reads published
   * content only. `'local'` runs them as the local user, as `vandra dev`
   * does, so that local preview can read drafts. It is refused when
   * `NODE_ENV` is `production`.
   */
  actor?: Actor | 'local'
  /** The local user that `actor: 'local'` stands for. Defaults to core's `local` actor. */
  localActor?: Actor
  /** The plugin host's mode: `local` with `actor: 'local'`, otherwise `in-process`. */
  mode?: HostOptions['mode']
}

export interface CoreClientOptions<S extends AnySchema> extends DefaultsOptions<S> {
  /** A core instance made with `createCore`. The client does not close it. */
  core: Core
  actor?: Actor
  /**
   * A preview token, as the site received it from the Studio's preview link.
   * Calls run as its preview actor, in place of `actor`. Make one client per
   * request over a core instance the app keeps.
   */
  previewToken?: string
}

export interface TransportClientOptions<S extends AnySchema> extends DefaultsOptions<S> {
  transport: Transport
}

export type ClientOptions<S extends AnySchema> =
  HttpClientOptions<S> | ConfigClientOptions<S> | CoreClientOptions<S> | TransportClientOptions<S>

type LocaleMode<O> = O extends { fallback: false } ? 'strict' : 'fallback'
type FallbackContext = { loc: 'fallback'; raw: false }
type StrictContext = { loc: 'strict'; raw: false }

/** Singletons that can be read without naming a locale. */
type PlainSingleton<S extends AnySchema> = {
  [N in SingletonName<S>]: IsLocalizedType<S, N> extends true ? never : N
}[SingletonName<S>]

export interface Client<S extends AnySchema, C extends OutputContext = DefaultContext>
  extends QueryApi<S, C> {
  /**
   * Read a singleton, typed as `T | null`. A singleton localised per document
   * needs a locale, here or as the client's default.
   */
  singleton<N extends C['loc'] extends 'none' ? PlainSingleton<S> : SingletonName<S>>(
    name: N,
  ): SingletonQuery<S, N, undefined, C>
  /** `singleton('homepage', { locale: 'de' })`, with the same fallback options as a query's `locale()`. */
  singleton<N extends SingletonName<S>, const O extends LocaleOptions<S> = {}>(
    name: N,
    options: { locale: LocaleOf<S> } & O,
  ): SingletonQuery<S, N, undefined, { loc: LocaleMode<O>; raw: false }>
  /** Run a query in the JSON form, untyped. */
  query(query: Query): Promise<QueryResponse>
  /** The document operations, with inputs and results typed by the schema. */
  readonly documents: DocumentsApi<S>
  /** Uploads and asset reads. Present on every client; the server refuses them when no asset store is configured. */
  readonly assets: AssetsApi<S>
  readonly schema: SchemaApi
  readonly system: SystemApi
  readonly actors: ActorsApi
  /** Run any operation by name. Built-in operations are typed. */
  call<N extends BuiltinName>(name: N, input: BuiltinInput<N>): Promise<BuiltinOutput<N>>
  /** A plugin's operation, or a name only known at run time. */
  call<N extends string>(name: N extends BuiltinName ? never : N, input?: unknown): Promise<unknown>
  /** Release the transport. An in-process client made from a config closes its core and store. */
  close(): Promise<void>
}

type OperationsIn<P extends string> = BuiltinName extends infer N
  ? N extends `${P}.${infer Rest}`
    ? Rest
    : never
  : never

/** Every built-in operation by namespace. The types make each list complete and exact. */
const SCHEMA_OPERATIONS: Record<OperationsIn<'schema'>, true> = { get: true }
const SYSTEM_OPERATIONS: Record<OperationsIn<'system'>, true> = {
  capabilities: true,
  info: true,
  permissions: true,
  check: true,
}
const ASSET_OPERATIONS: Record<OperationsIn<'assets'>, true> = {
  upload: true,
  requestUpload: true,
  completeUpload: true,
  get: true,
}
const DOCUMENT_OPERATIONS: Record<OperationsIn<'documents'>, true> = {
  query: true,
  get: true,
  create: true,
  createTranslation: true,
  translations: true,
  patch: true,
  patchMany: true,
  validate: true,
  publish: true,
  unpublish: true,
  discardDraft: true,
  delete: true,
  history: true,
  restore: true,
  usedBy: true,
  preview: true,
}
const ACTOR_OPERATIONS: Record<OperationsIn<'actors'>, true> = { resolve: true }

/** `Date` values become the stored datetime form, on every transport alike. */
function toJsonInput(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(toJsonInput)
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = toJsonInput(item)
    return out
  }
  return value
}

function localeForm(locale: ClientLocale<AnySchema> | undefined): LocaleForm | undefined {
  if (locale === undefined) return undefined
  if (typeof locale === 'string') return { code: locale }
  const form: LocaleForm = { code: locale.code }
  if (locale.fallback !== undefined) form.fallback = locale.fallback === false ? false : [...locale.fallback]
  if (locale.includeFallback !== undefined) form.includeFallback = locale.includeFallback
  return form
}

function transportFor(options: ClientOptions<AnySchema>): Transport {
  if ('transport' in options) return options.transport
  if ('core' in options)
    return coreTransport(options.core, {
      ...(options.actor ? { actor: options.actor } : {}),
      ...(options.previewToken !== undefined ? { previewToken: options.previewToken } : {}),
    })
  if ('config' in options) {
    const setup = inProcessSetup(options)
    // Loaded on first use, so that an HTTP-only bundle does not carry core's server half.
    return deferredTransport(async () => (await import('./local.js')).configTransport(options.config, setup))
  }
  if ('url' in options) return httpTransport(options)
  throw new TypeError('createClient needs a url, a config, a core or a transport.')
}

export function createClient<S extends AnySchema>(
  options: ClientOptions<S> & { locale: StrictClientLocale<S> },
): Client<S, StrictContext>
export function createClient<S extends AnySchema>(
  options: ClientOptions<S> & { locale: ClientLocale<S> },
): Client<S, FallbackContext>
export function createClient<S extends AnySchema>(
  options: ClientOptions<S> & { locale?: undefined },
): Client<S, DefaultContext>
export function createClient(options: ClientOptions<AnySchema>): Client<AnySchema, OutputContext> {
  const transport = transportFor(options)
  const locale = localeForm(options.locale)
  const api = createQueryApi<AnySchema>((query) => transport.query(query), {
    ...(locale ? { locale } : {}),
    ...(options.perspective ? { perspective: options.perspective } : {}),
  })

  const call = (name: string, input?: unknown) =>
    name === 'documents.query'
      ? transport.query(input as Query)
      : transport.call(name, toJsonInput(input ?? {}))

  const namespace = (prefix: string, names: Record<string, true>) =>
    Object.fromEntries(
      Object.keys(names).map((name) => [name, (input?: unknown) => call(`${prefix}.${name}`, input)]),
    )

  function singleton(name: string, options?: { locale: string } & LocaleOptions<AnySchema>) {
    let builder = api.from(name) as QueryBuilder<AnySchema, string, undefined, OutputContext>
    // A singleton is one document per locale, so the fallback chain picks
    // the version to return, as it does for a field.
    let chosen: LocaleForm | undefined = locale ? { ...locale } : undefined
    if (options !== undefined) {
      if (typeof options !== 'object' || options === null || typeof options.locale !== 'string')
        throw new TypeError("Pass the locale as an option: singleton(name, { locale: 'de' }).")
      const { locale: code, ...opts } = options
      chosen = localeForm({ code, ...opts }) as LocaleForm
    }
    if (chosen) {
      const fallback = chosen.fallback
      builder = builder.locale(chosen.code, {
        ...(fallback !== undefined ? { fallback } : {}),
        includeFallback: chosen.includeFallback ?? fallback !== false,
      })
    }
    return new SingletonQuery(builder)
  }

  return {
    from: api.from as Client<AnySchema, OutputContext>['from'],
    singleton: singleton as Client<AnySchema, OutputContext>['singleton'],
    query: (query) => transport.query(query),
    documents: {
      ...namespace('documents', DOCUMENT_OPERATIONS),
      patch(input: Record<string, unknown>, build?: (p: ReturnType<typeof patchBuilder>) => unknown) {
        if (build === undefined) return call('documents.patch', input)
        if ('patch' in input)
          throw new TypeError('Pass the patch steps as `patch` or build them with a callback, not both.')
        const p = patchBuilder()
        build(p)
        return call('documents.patch', { ...input, patch: p.steps })
      },
    } as unknown as DocumentsApi<AnySchema>,
    assets: namespace('assets', ASSET_OPERATIONS) as unknown as AssetsApi<AnySchema>,
    schema: namespace('schema', SCHEMA_OPERATIONS) as unknown as SchemaApi,
    system: namespace('system', SYSTEM_OPERATIONS) as unknown as SystemApi,
    actors: namespace('actors', ACTOR_OPERATIONS) as unknown as ActorsApi,
    call: call as Client<AnySchema, OutputContext>['call'],
    close: async () => {
      await transport.close?.()
    },
  }
}
