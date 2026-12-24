/**
 * Running one GraphQL request against a generated schema, with the limits a
 * public endpoint needs: a token limit on the parser, a depth limit on the
 * selection, introspection that can be turned off, and errors from anything
 * but core masked so they cannot leak internals.
 */
import { type Actor, type Core, isVandraError } from '@vandracms/core'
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

/**
 * Refuses a query that nests too deep, or that would hold more than
 * `maxTokens` selections with every fragment written out where it is spread.
 * Each fragment is measured once, so the check stays cheap for a query built
 * to grow without end, and nothing that walks the selection later has to
 * guard against one.
 */
function sizeLimit(maxDepth: number, maxTokens: number): (context: ValidationContext) => ASTVisitor {
  return (context) => {
    const fragments = new Map<string, FragmentDefinitionNode>()
    for (const definition of context.getDocument().definitions)
      if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition)
    type Size = { depth: number; selections: number }
    const measured = new Map<string, Size>()
    const measureFragment = (name: string): Size => {
      const known = measured.get(name)
      if (known) return known
      // A fragment that spreads itself finds this. Another rule refuses the query.
      measured.set(name, { depth: 0, selections: 0 })
      const fragment = fragments.get(name)
      if (fragment) measured.set(name, measure(fragment.selectionSet))
      return measured.get(name)!
    }
    const measure = (set: SelectionSetNode): Size => {
      const size = { depth: 0, selections: 0 }
      for (const selection of set.selections) {
        const inner =
          selection.kind === Kind.FRAGMENT_SPREAD
            ? measureFragment(selection.name.value)
            : selection.selectionSet
              ? measure(selection.selectionSet)
              : { depth: 0, selections: 0 }
        size.selections += 1 + inner.selections
        // Introspection never reaches the store, so only its size counts and not its depth.
        if (selection.kind === Kind.FIELD && selection.name.value.startsWith('__')) continue
        size.depth = Math.max(size.depth, inner.depth + (selection.kind === Kind.FIELD ? 1 : 0))
      }
      return size
    }
    return {
      OperationDefinition(node) {
        const { depth, selections } = measure(node.selectionSet)
        if (depth > maxDepth)
          context.reportError(
            new GraphQLError(`This query nests ${depth} levels deep. The limit is ${maxDepth}.`, {
              nodes: [node],
            }),
          )
        if (selections > maxTokens)
          context.reportError(
            new GraphQLError(
              `This query selects more than ${maxTokens} fields once its fragments are written out.`,
              { nodes: [node] },
            ),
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
  const rules = [...specifiedRules, sizeLimit(limits.maxDepth, limits.maxTokens)]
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
