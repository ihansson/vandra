import { VandraError } from '../errors.js'
import type { StoreCapabilities } from '../store.js'
import { type AnyOperation, toolName } from './define.js'
import type { JsonSchema } from './input.js'

/** An operation as surfaces describe it: everything except the code. */
export interface OperationInfo {
  name: string
  /** The MCP tool name. */
  tool: string
  description: string
  permission: string
  mutates: boolean
  destructive: boolean
  idempotent: boolean
  binary: boolean
  input: JsonSchema
  output: JsonSchema
}

export interface OperationRegistry {
  has(name: string): boolean
  get(name: string): AnyOperation | undefined
  /** Every registered operation, in registration order. */
  list(): AnyOperation[]
  /** Serialisable descriptions, for tool lists, OpenAPI and reference documentation. */
  describe(): OperationInfo[]
  /** Operations that were left out because the store lacks a capability they need. */
  unavailable(): Array<{ name: string; missing: Array<keyof StoreCapabilities> }>
}

export interface RegistryOptions {
  capabilities: StoreCapabilities
}

export function describeOperation(operation: AnyOperation): OperationInfo {
  return {
    name: operation.name,
    tool: toolName(operation.name),
    description: operation.description,
    permission: operation.permission,
    mutates: operation.mutates,
    destructive: operation.destructive ?? false,
    idempotent: operation.idempotent ?? false,
    binary: operation.binary ?? false,
    input: operation.input.toJSONSchema(),
    output: operation.output.toJSONSchema(),
  }
}

/**
 * Build the registry. An operation whose `requires` the store does not meet
 * is not registered, so no surface ever shows a feature that cannot work.
 */
export function createRegistry(
  operations: readonly AnyOperation[],
  options: RegistryOptions,
): OperationRegistry {
  const registered = new Map<string, AnyOperation>()
  const tools = new Map<string, string>()
  const unavailable: Array<{ name: string; missing: Array<keyof StoreCapabilities> }> = []
  const seen = new Set<string>()
  for (const operation of operations) {
    if (seen.has(operation.name))
      throw new VandraError('invalid_schema', `The operation "${operation.name}" is defined twice.`)
    seen.add(operation.name)
    const tool = toolName(operation.name)
    const clash = tools.get(tool.toLowerCase())
    if (clash)
      throw new VandraError(
        'invalid_schema',
        `The operations "${clash}" and "${operation.name}" differ only by case.`,
      )
    tools.set(tool.toLowerCase(), operation.name)
    const missing = (operation.requires ?? []).filter((capability) => !options.capabilities[capability])
    if (missing.length) unavailable.push({ name: operation.name, missing })
    else registered.set(operation.name, operation)
  }
  return {
    has: (name) => registered.has(name),
    get: (name) => registered.get(name),
    list: () => [...registered.values()],
    describe: () => [...registered.values()].map(describeOperation),
    unavailable: () => unavailable.map((entry) => ({ ...entry, missing: [...entry.missing] })),
  }
}
