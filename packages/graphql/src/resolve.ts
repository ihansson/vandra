/**
 * The root resolvers. Each root field is one call to `documents.query` (or
 * `documents.get` and then `documents.query`) as the request's actor, so
 * access rules, the draft permission and the reference depth limit apply
 * exactly as on the HTTP and MCP surfaces. Fields below the root read the
 * rows the engine returned.
 */
import {
  type Actor,
  type Core,
  isVandraError,
  type LocaleForm,
  type Query,
  type QueryResponse,
  type StoredDocument,
  type TypeManifest,
} from '@vandracms/core'
import {
  type FieldNode,
  GraphQLError,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  getNamedType,
  isObjectType,
} from 'graphql'
import { collect, selectDocument } from './select.js'
import { toOrderBy, toWhere } from './where.js'

/** What every resolver is given as the GraphQL context value. */
export interface GraphQLContext {
  readonly core: Core
  /** Who the request runs as, from `PluginContext.authenticate`. */
  readonly actor: Actor
  /** The page size of a list when the query gives no `limit`. */
  readonly defaultLimit: number
  /** The largest `limit` a list accepts. */
  readonly maxLimit: number
}

/** What the resolvers need to know about the schema's locales. */
export interface Site {
  readonly locales: readonly string[]
  readonly defaultLocale: string | undefined
}

type Args = Record<string, unknown>

/** A core error as a GraphQL error, with the core's code in `extensions.code`. */
export function graphqlError(error: unknown): unknown {
  if (!isVandraError(error)) return error
  return new GraphQLError(error.message, {
    originalError: error,
    extensions: {
      code: error.code,
      ...(error.path ? { queryPath: error.path } : {}),
      ...(error.details ? { details: error.details } : {}),
    },
  })
}

async function call<T>(context: GraphQLContext, name: string, input: unknown): Promise<T> {
  try {
    return (await context.core.call(name, input, { actor: context.actor })) as T
  } catch (error) {
    throw graphqlError(error)
  }
}

function query(context: GraphQLContext, input: Query): Promise<QueryResponse<Record<string, unknown>>> {
  return call(context, 'documents.query', input)
}

function perspective(args: Args): Query['perspective'] {
  return args.perspective === 'draft' ? 'draft' : 'published'
}

/**
 * The locale of a read. A schema with locales always reads in one, the
 * default unless the caller names another, so a localised field is always a
 * single value and its GraphQL type can say so.
 */
function locale(site: Site, args: Args, own?: string): LocaleForm | undefined {
  if (site.locales.length === 0) return undefined
  const code = typeof args.locale === 'string' ? args.locale : (own ?? site.defaultLocale ?? site.locales[0])
  if (code === undefined) return undefined
  const form: LocaleForm = { code }
  if (Array.isArray(args.fallback)) form.fallback = args.fallback as string[]
  if (args.includeFallback === true) form.includeFallback = true
  return form
}

function returned(info: GraphQLResolveInfo): GraphQLObjectType {
  const type = getNamedType(info.returnType)
  if (!isObjectType(type)) throw new GraphQLError(`"${info.fieldName}" does not return an object type.`)
  return type
}

function withLocale(query: Query, form: LocaleForm | undefined): Query {
  return form ? { ...query, locale: form } : query
}

/** One document by id, as stored, or null. Applies the read rules. */
async function stored(context: GraphQLContext, id: unknown, args: Args): Promise<StoredDocument | null> {
  const { document } = await call<{ document: StoredDocument | null }>(context, 'documents.get', {
    id,
    perspective: perspective(args),
  })
  return document
}

async function first(context: GraphQLContext, input: Query): Promise<Record<string, unknown> | null> {
  const { items } = await query(context, { ...input, limit: 1 })
  return items[0] ?? null
}

/** `post(id:)`. A document-localised type with no `locale` reads the document in its own locale. */
export async function resolveDocument(
  site: Site,
  type: TypeManifest,
  args: Args,
  context: GraphQLContext,
  info: GraphQLResolveInfo,
): Promise<Record<string, unknown> | null> {
  let own: string | undefined
  if (type.localized && typeof args.locale !== 'string' && site.locales.length > 0) {
    const doc = await stored(context, args.id, args)
    if (!doc || doc._type !== type.name) return null
    own = doc._locale
  }
  return first(
    context,
    withLocale(
      {
        from: type.name,
        where: { _id: String(args.id) },
        select: selectDocument({ info }, returned(info), info.fieldNodes),
        perspective: perspective(args),
      },
      locale(site, args, own),
    ),
  )
}

/** `documentById(id:)`: the document's type is looked up first, then it is read with that type's selection. */
export async function resolveAnyDocument(
  site: Site,
  graphqlName: (type: string) => string | undefined,
  args: Args,
  context: GraphQLContext,
  info: GraphQLResolveInfo,
): Promise<Record<string, unknown> | null> {
  const doc = await stored(context, args.id, args)
  if (!doc) return null
  const name = graphqlName(doc._type)
  const type = name === undefined ? undefined : info.schema.getType(name)
  if (!type || !isObjectType(type)) return null
  return first(
    context,
    withLocale(
      {
        from: doc._type,
        where: { _id: doc._id },
        select: selectDocument({ info }, type, info.fieldNodes),
        perspective: perspective(args),
      },
      locale(site, args, typeof args.locale === 'string' ? undefined : doc._locale),
    ),
  )
}

/** A singleton, in the requested or default locale. */
export function resolveSingleton(
  site: Site,
  type: TypeManifest,
  args: Args,
  context: GraphQLContext,
  info: GraphQLResolveInfo,
): Promise<Record<string, unknown> | null> {
  return first(
    context,
    withLocale(
      {
        from: type.name,
        select: selectDocument({ info }, returned(info), info.fieldNodes),
        perspective: perspective(args),
      },
      locale(site, args),
    ),
  )
}

/** `allPost`: one page, with `count` asked of the engine only when it is selected. */
export async function resolveList(
  site: Site,
  type: TypeManifest,
  args: Args,
  context: GraphQLContext,
  info: GraphQLResolveInfo,
): Promise<QueryResponse<Record<string, unknown>>> {
  const list = returned(info)
  const fields = collect(
    { info },
    list,
    info.fieldNodes.map((node) => node.selectionSet),
  )
  const items: FieldNode[] = []
  let count = false
  for (const nodes of fields.values()) {
    const name = nodes[0]!.name.value
    if (name === 'items') items.push(...nodes)
    else if (name === 'count') count = true
  }
  const item = getNamedType(list.getFields().items!.type)
  if (!isObjectType(item)) throw new GraphQLError('A list must hold documents.')

  const limit = args.limit === null || args.limit === undefined ? context.defaultLimit : Number(args.limit)
  if (!Number.isInteger(limit) || limit < 0 || limit > context.maxLimit)
    throw new GraphQLError(`"limit" must be a whole number from 0 to ${context.maxLimit}.`, {
      extensions: { code: 'invalid_query' },
    })

  const input: Query = {
    from: type.name,
    select: selectDocument({ info }, item, items),
    perspective: perspective(args),
    limit,
  }
  const where = toWhere(args.where)
  if (where) input.where = where
  const orderBy = toOrderBy(args.orderBy)
  if (orderBy) input.orderBy = orderBy
  if (typeof args.offset === 'number') input.offset = args.offset
  if (typeof args.cursor === 'string') input.cursor = args.cursor
  if (typeof args.search === 'string') input.search = args.search
  if (count) input.count = true
  const response = await query(context, withLocale(input, locale(site, args)))
  return { items: response.items, count: response.count, cursor: response.cursor }
}
