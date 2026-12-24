/**
 * `@vandracms/graphql`: an optional, read-only GraphQL surface (spec section 05,
 * "GraphQL"). The schema is generated from the Vandra schema's manifest and
 * every query is answered through `documents.query`, so access rules, drafts
 * and locales work as on every other surface.
 */
import type { AnySchema } from '@vandracms/core'
import { printSchema } from 'graphql'
import { graphqlSchemaOf, type SchemaOptions } from './schema.js'

export {
  DEFAULT_LIMITS,
  type ExecuteInput,
  type ExecuteLimits,
  type ExecuteOutput,
  executeGraphQL,
} from './execute.js'
export { GRAPHQL_PATH, GRAPHQL_PLUGIN, type GraphQLOptions, graphql } from './plugin.js'
export type { GraphQLContext } from './resolve.js'
export {
  ASSET_OBJECT,
  buildGraphQLSchema,
  DOCUMENT_INTERFACE,
  graphqlFieldName,
  graphqlSchemaOf,
  graphqlTypeName,
  type SchemaOptions,
} from './schema.js'

/** The generated schema in GraphQL's schema language, for code generators and clients. */
export function printGraphQLSchema(
  schema: AnySchema,
  options: Omit<SchemaOptions, 'assetFields'> = {},
): string {
  return printSchema(graphqlSchemaOf(schema, options))
}
