/**
 * Running one GraphQL request against a generated schema, with the limits a
 * public endpoint needs: a token limit on the parser, a depth limit on the
 * selection, introspection that can be turned off, and errors from anything
 * but core masked so they cannot leak internals.
 */
import { type Actor, type Core, isVandraError } from '@vandra/core'
import {
  type ASTVisitor,
  type DocumentNode,
  type ExecutionResult,
  execute,
  type FragmentDefinitionNode,
  GraphQLError,
  type GraphQLFormattedError,
  type GraphQLSchema,
  Kind,
  NoSchemaIntrospectionCustomRule,
  parse,
  type SelectionSetNode,
  specifiedRules,
  type ValidationContext,
  validate,
} from 'graphql'
import type { GraphQLContext } from './resolve.js'

export interface ExecuteLimits {
  /** Answer introspection queries. Defaults to true. */
  introspection?: boolean
  /** How deep a selection may nest, introspection aside. Defaults to 12. */
  maxDepth?: number
  /** How many tokens the parser reads before it gives up. Defaults to 5000. */
  maxTokens?: number
  /** The page size of a list with no `limit`. Defaults to 100. */
  defaultLimit?: number
  /** The largest `limit` a list accepts. Defaults to 1000. */
  maxLimit?: number
  /** Told about errors that are not core's, which the response reports only as internal. */
  onError?: (error: unknown) => void
}

export interface ExecuteInput extends ExecuteLimits {
  core: Core
  actor: Actor
  schema: GraphQLSchema
  /** The GraphQL document. */
  query: string
  variables?: Record<string, unknown> | null
  operationName?: string | null
}

export interface ExecuteOutput {
  /** True when the request never ran because it did not parse or validate. */
  requestError: boolean
  body: { data?: unknown; errors?: GraphQLFormattedError[] }
}

export const DEFAULT_LIMITS = {
  introspection: true,
  maxDepth: 12,
  maxTokens: 5000,
  defaultLimit: 100,
  maxLimit: 1000,
} as const

function depthLimit(max: number): (context: ValidationContext) => ASTVisitor {
  return (context) => {
    const fragments = new Map<string, FragmentDefinitionNode>()
    for (const definition of context.getDocument().definitions)
      if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition)
    const measure = (set: SelectionSetNode, depth: number, seen: ReadonlySet<string>): number => {
      let deepest = depth
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          // Introspection never reaches the store, and the token limit bounds it.
          if (selection.name.value.startsWith('__')) continue
          deepest = Math.max(
            deepest,
            selection.selectionSet ? measure(selection.selectionSet, depth + 1, seen) : depth + 1,
          )
        } else if (selection.kind === Kind.INLINE_FRAGMENT)
          deepest = Math.max(deepest, measure(selection.selectionSet, depth, seen))
        else {
          const name = selection.name.value
          const fragment = fragments.get(name)
          if (fragment && !seen.has(name))
            deepest = Math.max(deepest, measure(fragment.selectionSet, depth, new Set([...seen, name])))
        }
      }
      return deepest
    }
    return {
      OperationDefinition(node) {
        const depth = measure(node.selectionSet, 0, new Set())
        if (depth > max)
          context.reportError(
            new GraphQLError(`This query nests ${depth} levels deep. The limit is ${max}.`, {
              nodes: [node],
            }),
          )
      },
    }
  }
}

function requestError(errors: readonly GraphQLError[]): ExecuteOutput {
  return { requestError: true, body: { errors: errors.map((error) => error.toJSON()) } }
}

function format(error: GraphQLError, onError: ((error: unknown) => void) | undefined): GraphQLFormattedError {
  const original = error.originalError
  if (original === undefined || original instanceof GraphQLError || isVandraError(original))
    return error.toJSON()
  onError?.(original)
  return {
    message: 'Internal error.',
    ...(error.locations ? { locations: error.locations } : {}),
    ...(error.path ? { path: error.path } : {}),
    extensions: { code: 'internal' },
  }
}

/** Parse, validate and run one GraphQL request as `actor`. */
export async function executeGraphQL(input: ExecuteInput): Promise<ExecuteOutput> {
  const limits = { ...DEFAULT_LIMITS, ...withoutUndefined(input) }
  let document: DocumentNode
  try {
    document = parse(input.query, { maxTokens: limits.maxTokens })
  } catch (error) {
    if (error instanceof GraphQLError) return requestError([error])
    throw error
  }
  const rules = [...specifiedRules, depthLimit(limits.maxDepth)]
  if (!limits.introspection) rules.push(NoSchemaIntrospectionCustomRule)
  const invalid = validate(input.schema, document, rules)
  if (invalid.length > 0) return requestError(invalid)

  const contextValue: GraphQLContext = {
    core: input.core,
    actor: input.actor,
    defaultLimit: limits.defaultLimit,
    maxLimit: limits.maxLimit,
  }
  const result: ExecutionResult = await execute({
    schema: input.schema,
    document,
    contextValue,
    variableValues: input.variables ?? undefined,
    operationName: input.operationName ?? undefined,
  })
  const body: ExecuteOutput['body'] = {}
  if (result.errors?.length) body.errors = result.errors.map((error) => format(error, input.onError))
  // A request whose variables or operation name were wrong never ran: it has no data.
  if (result.data !== undefined) body.data = result.data
  return { requestError: result.data === undefined, body }
}

function withoutUndefined(input: ExecuteLimits): ExecuteLimits {
  const out: Record<string, unknown> = {}
  for (const key of ['introspection', 'maxDepth', 'maxTokens', 'defaultLimit', 'maxLimit'] as const)
    if (input[key] !== undefined) out[key] = input[key]
  return out as ExecuteLimits
}
