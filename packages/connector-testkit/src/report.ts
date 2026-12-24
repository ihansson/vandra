import type { AssetStore, DocumentStore, StoreCapabilities } from '@vandracms/core'
import { ASSET_CHECKS, type AssetCheck } from './asset-checks.js'
import { CAPABILITY_NAMES, type CheckEnv, STORE_CHECKS, type StoreCheck } from './store-checks.js'

export type Factory<S> = () => S | Promise<S>

export interface ConformanceOptions {
  /** How long to wait for asynchronous effects such as `watch` notifications. Default 2000 ms. */
  timeoutMs?: number
}

export interface CheckOutcome {
  id: string
  group: string
  title: string
  status: 'pass' | 'fail' | 'skip'
  error?: string
}

export interface ConformanceReport {
  store: string
  passed: boolean
  outcomes: CheckOutcome[]
}

const DESCRIPTIONS: Record<keyof StoreCapabilities, string> = {
  query: 'Filters, sorts and pages inside the store',
  transactions: 'Multi-document writes are atomic',
  drafts: 'Separate draft and published copies',
  history: 'Revision history',
  search: 'Full text search',
  watch: 'Change notifications',
  version: 'Cheap version token',
  concurrentWriters: 'Safe to write from several processes',
  aggregate: 'Groups and counts inside the store',
}

/**
 * The capability table for a store's README, in Markdown. Concurrent writers
 * cannot be tested from one process, so the kit only records the claim.
 */
export function capabilityTable(capabilities: StoreCapabilities): string {
  const rows = CAPABILITY_NAMES.map((name) => {
    const supported = capabilities[name] ? 'Yes' : 'No'
    const note =
      name === 'concurrentWriters' && capabilities[name] ? ' (declared, not tested by the kit)' : ''
    return `| \`${name}\` | ${DESCRIPTIONS[name]} | ${supported}${note} |`
  })
  return ['| Capability | Meaning | Supported |', '| --- | --- | --- |', ...rows].join('\n')
}

export function resolveEnv(options: ConformanceOptions = {}): CheckEnv {
  return { timeoutMs: options.timeoutMs ?? 2000 }
}

async function runOne<S extends { name: string; close?: () => Promise<void> }, C>(
  check: {
    id: string
    group: string
    title: string
    applies?: (caps: C) => boolean
    run(store: S, env: CheckEnv): Promise<void>
  },
  factory: Factory<S>,
  capabilities: (store: S) => C,
  env: CheckEnv,
): Promise<CheckOutcome> {
  const base = { id: check.id, group: check.group, title: check.title }
  let store: S | undefined
  try {
    store = await factory()
    if (check.applies && !check.applies(capabilities(store))) return { ...base, status: 'skip' }
    await check.run(store, env)
    return { ...base, status: 'pass' }
  } catch (error) {
    return { ...base, status: 'fail', error: error instanceof Error ? error.message : String(error) }
  } finally {
    await (store as { close?: () => Promise<void> } | undefined)?.close?.()
  }
}

/**
 * Runs every store check without a test runner and returns the outcomes.
 * The factory is called once per check and must return an empty store.
 */
export async function checkStore(
  factory: Factory<DocumentStore>,
  options: ConformanceOptions = {},
  checks: readonly StoreCheck[] = STORE_CHECKS,
): Promise<ConformanceReport> {
  const env = resolveEnv(options)
  const outcomes: CheckOutcome[] = []
  for (const check of checks) outcomes.push(await runOne(check, factory, (store) => store.capabilities, env))
  const probe = await factory()
  await probe.close?.()
  return { store: probe.name, passed: outcomes.every((o) => o.status !== 'fail'), outcomes }
}

/** Runs every asset store check without a test runner and returns the outcomes. */
export async function checkAssetStore(
  factory: Factory<AssetStore>,
  options: ConformanceOptions = {},
  checks: readonly AssetCheck[] = ASSET_CHECKS,
): Promise<ConformanceReport> {
  const env = resolveEnv(options)
  const outcomes: CheckOutcome[] = []
  for (const check of checks) outcomes.push(await runOne(check, factory, (store) => store.capabilities, env))
  const probe = await factory()
  return { store: probe.name, passed: outcomes.every((o) => o.status !== 'fail'), outcomes }
}
