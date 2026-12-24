/**
 * The OpenAPI document (spec section 02): generated from the operation
 * registry, like the MCP tool list, so it can never describe a route the
 * server does not have. It lists the operations the caller holds the
 * permission for, as `system.info` and the MCP tool list do.
 */
import type { JsonSchema, OperationInfo } from '@vandracms/core'

type Schema = Record<string, unknown>
type Properties = Record<string, Schema>

export const OPENAPI_PATH = '/v1/openapi.json'

export interface OpenApiOptions {
  /** Where the handler is mounted, such as `/cms`. Becomes the server URL. */
  basePath: string
  /** The operations to list, usually `core.operationsFor(actor)`. */
  operations: readonly OperationInfo[]
  /** Whether an asset store is configured, which adds the file routes. */
  assets: boolean
  /** Whether MCP over HTTP is mounted at `/mcp`. */
  mcp: boolean
}

const ERROR_RESPONSE = { $ref: '#/components/responses/Error' }

const ERROR_SCHEMA: Schema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: {
          type: 'string',
          enum: [
            'validation',
            'invalid_query',
            'invalid_schema',
            'unauthenticated',
            'forbidden',
            'not_found',
            'conflict',
            'already_exists',
            'unsupported',
            'internal',
          ],
        },
        message: { type: 'string' },
        path: { type: 'array', items: { type: ['string', 'number'] } },
        details: { type: 'object' },
      },
    },
  },
}

/** An operation's input as JSON takes it over HTTP: no streams, and upload by `url` as well as `base64`. */
function httpInput(operation: OperationInfo): JsonSchema {
  const input = operation.input as Schema
  const properties: Properties = { ...((input.properties as Properties | undefined) ?? {}) }
  let required = [...((input.required as string[] | undefined) ?? [])]
  if (operation.binary) {
    delete properties.body
    required = required.filter((name) => name !== 'body')
    properties.url = {
      type: 'string',
      description:
        'An http or https address the server downloads the file from, instead of base64. Only public addresses are fetched.',
    }
  }
  const content = properties.content as { enum?: unknown[] } | undefined
  if (content?.enum?.includes('stream'))
    properties.content = {
      ...content,
      enum: content.enum.filter((value) => value !== 'stream'),
      description: 'Also return the file as base64. For small files only.',
    }
  const out: Schema = { ...input, type: 'object', properties }
  if (required.length) out.required = required
  else delete out.required
  return out as JsonSchema
}

function json(schema: unknown, description: string): Schema {
  return { description, content: { 'application/json': { schema } } }
}

const QUERY_DESCRIPTION =
  'A query in the JSON form (spec section 05): `from`, `where`, `select`, `orderBy`, `limit`, `offset`, `cursor`, `perspective` and `locale`, or `aggregate` for counts and figures by group.'

/** The OpenAPI 3.1 document for this server and this caller. */
export function openApiDocument(options: OpenApiOptions): Schema {
  const { operations } = options
  const paths: Record<string, Schema> = {}
  const query = operations.find((operation) => operation.name === 'documents.query')
  const get = operations.find((operation) => operation.name === 'documents.get')
  const upload = operations.find((operation) => operation.name === 'assets.upload')
  const assetGet = operations.find((operation) => operation.name === 'assets.get')

  for (const operation of operations) {
    const tag = operation.name.split('.')[0]!
    paths[`/v1/op/${operation.name}`] = {
      post: {
        operationId: operation.tool,
        summary: operation.name,
        description: operation.description,
        tags: [tag],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: httpInput(operation) } },
        },
        responses: {
          '200': json(operation.output, 'The operation’s output.'),
          default: ERROR_RESPONSE,
        },
        'x-vandra-permission': operation.permission,
        'x-vandra-mutates': operation.mutates,
        'x-vandra-destructive': operation.destructive,
        'x-vandra-idempotent': operation.idempotent,
      },
    }
  }

  const cacheHeaders = {
    ETag: { schema: { type: 'string' }, description: 'A weak tag. Send it back as `If-None-Match`.' },
    'Vandra-Cache-Tags': {
      schema: { type: 'string' },
      description: '`type:<name>` and `id:<id>` tags, comma-separated, for purging a CDN on publish.',
    },
  }
  const notModified = { description: 'The caller’s copy is current.' }

  if (query) {
    paths['/v1/query'] = {
      get: {
        operationId: 'query',
        summary: 'documents.query, cacheable',
        description: `${query.description}\n\nThe query is the JSON form with keys sorted, base64url encoded. Only the published perspective is cached.`,
        tags: ['documents'],
        parameters: [
          {
            name: 'q',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description:
              'The JSON query, base64url encoded, as `encodeQuery` from @vandracms/core writes it.',
          },
          { name: 'If-None-Match', in: 'header', schema: { type: 'string' } },
        ],
        responses: {
          '200': { ...json(query.output, 'The results.'), headers: cacheHeaders },
          '304': notModified,
          default: ERROR_RESPONSE,
        },
      },
      post: {
        operationId: 'queryPost',
        summary: 'documents.query',
        description: `${query.description}\n\nNever cached. Use it for drafts and long queries.`,
        tags: ['documents'],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { ...query.input, description: QUERY_DESCRIPTION } } },
        },
        responses: { '200': json(query.output, 'The results.'), default: ERROR_RESPONSE },
      },
    }
  }

  if (query)
    paths['/v1/events'] = {
      get: {
        operationId: 'events',
        summary: 'Changed documents, as server-sent events',
        description:
          'Holds the response open and sends `event: change` with `{ "ids": [...] }` whenever documents change, after gathering changes for a moment. Only ids the caller can read are sent, in the draft perspective when the caller may read drafts. A preview page uses it to update itself as the Studio saves. A preview token may be passed as the `vandra-preview` parameter.',
        tags: ['documents'],
        parameters: [{ name: 'vandra-preview', in: 'query', schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'A stream of `ready` and `change` events.',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          default: ERROR_RESPONSE,
        },
      },
    }

  if (get)
    paths['/v1/documents/{id}'] = {
      get: {
        operationId: 'getDocument',
        summary: 'documents.get, published, cacheable',
        description: get.description,
        tags: ['documents'],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'If-None-Match', in: 'header', schema: { type: 'string' } },
        ],
        responses: {
          '200': { ...json(get.output, 'The document, or `{ "document": null }`.'), headers: cacheHeaders },
          '304': notModified,
          default: ERROR_RESPONSE,
        },
      },
    }

  if (options.assets && upload)
    paths['/v1/assets'] = {
      put: {
        operationId: 'uploadAsset',
        summary: 'assets.upload with the file as the body',
        description: `${upload.description}\n\nThe body is the file. Send \`Vandra-Upload: 1\`, which a plain HTML form cannot.`,
        tags: ['assets'],
        parameters: [
          { name: 'filename', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'mimeType', in: 'query', schema: { type: 'string' } },
          { name: 'id', in: 'query', schema: { type: 'string' } },
          {
            name: 'fields',
            in: 'query',
            schema: { type: 'string' },
            description: 'Asset field values as JSON.',
          },
          { name: 'Vandra-Upload', in: 'header', required: true, schema: { type: 'string', enum: ['1'] } },
        ],
        requestBody: {
          required: true,
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
        responses: {
          '200': json(upload.output, 'The same file was uploaded before.'),
          '201': json(upload.output, 'A new asset.'),
          default: ERROR_RESPONSE,
        },
      },
    }

  if (options.assets && assetGet)
    paths['/v1/assets/{id}'] = {
      get: {
        operationId: 'assetFile',
        summary: 'An asset’s file by the asset’s id',
        description:
          'The file, with the same read rules as documents. A preview link may pass its token as `vandra-preview`.',
        tags: ['assets'],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'vandra-preview', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'The file, with its stored content type.' },
          default: ERROR_RESPONSE,
        },
      },
    }

  if (options.mcp)
    paths['/mcp'] = {
      post: {
        operationId: 'mcp',
        summary: 'MCP over streamable HTTP',
        description:
          'The Model Context Protocol endpoint. Every operation listed here is also an MCP tool, named with dots replaced by underscores.',
        tags: ['mcp'],
        responses: { '200': { description: 'An MCP response.' }, default: ERROR_RESPONSE },
      },
    }

  paths[OPENAPI_PATH] = {
    get: {
      operationId: 'openApi',
      summary: 'This document',
      description: 'Lists the operations the caller may run.',
      tags: ['system'],
      responses: { '200': json({ type: 'object' }, 'An OpenAPI 3.1 document.') },
    },
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Vandra',
      version: '1',
      description:
        'The Vandra HTTP API. Every operation is `POST /v1/op/<name>` with its input as the JSON body. Reads also have cacheable `GET` routes.',
    },
    servers: [{ url: options.basePath || '/' }],
    paths,
    components: {
      schemas: { Error: ERROR_SCHEMA },
      responses: { Error: json({ $ref: '#/components/schemas/Error' }, 'The error.') },
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'A token from an auth plugin, such as @vandracms/auth-token, or a preview token.',
        },
      },
    },
    security: [{}, { bearer: [] }],
  }
}
