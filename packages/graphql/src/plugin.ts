/**
 * The server plugin: a GraphQL endpoint at `/plugins/graphql`, following the
 * GraphQL over HTTP specification. It accepts `GET` with `query`,
 * `variables` and `operationName` in the URL and `POST` with a JSON body.
 * Each request runs as the actor `PluginContext.authenticate` finds for it,
 * so it sees exactly what the same caller would see on `/v1/query`.
 */
import {
  type Core,
  definePlugin,
  type ErrorCode,
  isVandraError,
  type PluginContext,
  type ServerPlugin,
} from '@vandracms/core'
import type { GraphQLFormattedError, GraphQLSchema } from 'graphql'
import { type ExecuteLimits, executeGraphQL } from './execute.js'
import { graphqlSchemaOf } from './schema.js'

export const GRAPHQL_PLUGIN = 'graphql'
/** Where the endpoint is, relative to where the server is mounted. */
export const GRAPHQL_PATH = '/plugins/graphql'

export interface GraphQLOptions extends Omit<ExecuteLimits, 'onError'> {
  /** The largest request body, in bytes. Defaults to 100 KB. */
  maxBodySize?: number
  /** Told about errors the response reports only as internal. Defaults to `console.error`. */
  onError?: (error: unknown, request: Request) => void
}

const DEFAULT_MAX_BODY = 100_000
const JSON_TYPE = 'application/json'
const GRAPHQL_RESPONSE_TYPE = 'application/graphql-response+json'

interface Params {
  query: string
  variables: Record<string, unknown> | null
  operationName: string | null
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: ErrorCode,
    readonly headers: Record<string, string> = {},
  ) {
    super(message)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, `${what} is not valid JSON.`, 'validation')
  }
}

function checkParams(raw: Record<string, unknown>): Params {
  const { query, variables, operationName } = raw
  if (typeof query !== 'string' || !query.trim())
    throw new HttpError(400, 'A GraphQL request needs "query", the GraphQL document.', 'validation')
  if (variables !== undefined && variables !== null && !isRecord(variables))
    throw new HttpError(400, '"variables" must be an object.', 'validation')
  if (operationName !== undefined && operationName !== null && typeof operationName !== 'string')
    throw new HttpError(400, '"operationName" must be a string.', 'validation')
  return {
    query,
    variables: (variables as Record<string, unknown> | null) ?? null,
    operationName: operationName ?? null,
  }
}

async function readBody(request: Request, max: number): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  const tooLarge = () => new HttpError(413, `The request body is larger than ${max} bytes.`, 'validation')
  if (declared > max) throw tooLarge()
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      throw tooLarge()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function readParams(request: Request, maxBody: number): Promise<Params> {
  if (request.method === 'GET') {
    const search = new URL(request.url).searchParams
    const variables = search.get('variables')
    return checkParams({
      query: search.get('query') ?? undefined,
      variables: variables ? parseJson(variables, '"variables"') : undefined,
      operationName: search.get('operationName') ?? undefined,
    })
  }
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== JSON_TYPE) throw new HttpError(415, `Send the request as ${JSON_TYPE}.`, 'validation')
  const body = parseJson(await readBody(request, maxBody), 'The request body')
  if (!isRecord(body)) throw new HttpError(400, 'The request body must be a JSON object.', 'validation')
  return checkParams(body)
}

function respond(
  status: number,
  body: { data?: unknown; errors?: GraphQLFormattedError[] },
  mediaType: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': `${mediaType}; charset=utf-8`,
      // Responses depend on who asks and may hold drafts, so nothing between keeps them.
      'cache-control': 'no-store',
      ...headers,
    },
  })
}

/**
 * The GraphQL surface (spec section 05, "GraphQL"). Read-only: queries only,
 * no mutations or subscriptions.
 *
 * ```ts
 * // vandra.config.ts
 * import { graphql } from '@vandracms/graphql'
 * export default defineConfig({ schema, store, plugins: [graphql()] })
 * ```
 */
export function graphql(options: GraphQLOptions = {}): ServerPlugin {
  const schemas = new WeakMap<Core, GraphQLSchema>()
  const maxBody = options.maxBodySize ?? DEFAULT_MAX_BODY
  const report =
    options.onError ??
    ((error: unknown, request: Request) => console.error(`GraphQL ${request.method} ${request.url}`, error))

  const schemaFor = (core: Core): GraphQLSchema => {
    let schema = schemas.get(core)
    if (!schema) {
      schema = graphqlSchemaOf(core.schema, { search: core.capabilities.search })
      schemas.set(core, schema)
    }
    return schema
  }

  async function handle(request: Request, context: PluginContext): Promise<Response> {
    const accept = request.headers.get('accept') ?? ''
    // Clients that ask for the newer media type get status codes that say what went wrong.
    const modern = accept.includes(GRAPHQL_RESPONSE_TYPE)
    const mediaType = modern ? GRAPHQL_RESPONSE_TYPE : JSON_TYPE
    const fail = (status: number, message: string, code: ErrorCode, headers?: Record<string, string>) =>
      respond(status, { errors: [{ message, extensions: { code } }] }, mediaType, headers)

    try {
      if (request.method !== 'GET' && request.method !== 'POST')
        throw new HttpError(405, 'Use GET or POST.', 'unsupported', { allow: 'GET, POST' })
      const params = await readParams(request, maxBody)
      const actor = await context.authenticate(request)
      const output = await executeGraphQL({
        ...options,
        core: context.core,
        actor,
        schema: schemaFor(context.core),
        query: params.query,
        variables: params.variables,
        operationName: params.operationName,
        onError: (error) => report(error, request),
      })
      return respond(output.requestError && modern ? 400 : 200, output.body, mediaType)
    } catch (error) {
      if (error instanceof HttpError) return fail(error.status, error.message, error.code, error.headers)
      if (isVandraError(error) && error.code === 'unauthenticated')
        return fail(401, error.message, error.code)
      report(error, request)
      // A schema GraphQL cannot express is the operator's to fix, so its message is shown.
      if (isVandraError(error) && error.code === 'invalid_schema') return fail(500, error.message, error.code)
      return fail(500, 'Internal error.', 'internal')
    }
  }

  return definePlugin({ name: GRAPHQL_PLUGIN, routes: { [GRAPHQL_PATH]: handle } })
}
