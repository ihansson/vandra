/**
 * `@vandracms/connector-testkit` (spec section 06): the conformance suite any
 * document store or asset store runs against itself.
 *
 * ```ts
 * import { runStoreConformance } from '@vandracms/connector-testkit'
 * runStoreConformance(() => myStore({ ... }))
 * ```
 */
import type { AssetStore, DocumentStore, StoreCapabilities } from '@vandracms/core'
import { afterAll, describe, it } from 'vitest'
import { ASSET_CHECKS } from './asset-checks.js'
import { KIT_SCHEMA } from './fixtures.js'
import { type ConformanceOptions, capabilityTable, type Factory, resolveEnv } from './report.js'
import { STORE_CHECKS } from './store-checks.js'

export * from './checks.js'
export { type TestPluginContextOptions, testPluginContext } from './plugins.js'

export interface RunConformanceOptions extends ConformanceOptions {
  /** The name shown on the test suite. Defaults to the store's `name`. */
  name?: string
  /** Print the capability table for the README after the suite. Default true. */
  printCapabilities?: boolean
}

type Closable = { close?: () => Promise<void> }

function register<S extends object, C>(
  label: string,
  checks: ReadonlyArray<{
    id: string
    group: string
    title: string
    applies?: (caps: C) => boolean
    run(store: S, env: ReturnType<typeof resolveEnv>): Promise<void>
  }>,
  factory: Factory<S>,
  capabilities: (store: S) => C,
  options: ConformanceOptions,
  onCapabilities?: (caps: C) => void,
) {
  const env = resolveEnv(options)
  describe(label, () => {
    const groups = [...new Set(checks.map((check) => check.group))]
    for (const group of groups)
      describe(group, () => {
        for (const check of checks.filter((c) => c.group === group))
          it(check.title, async (ctx) => {
            const store = await factory()
            try {
              const caps = capabilities(store)
              onCapabilities?.(caps)
              if (check.applies && !check.applies(caps)) {
                ctx.skip()
                return
              }
              await check.run(store, env)
            } finally {
              await (store as Closable).close?.()
            }
          })
      })
  })
}

/**
 * Registers the document store conformance suite with Vitest. The factory is
 * called once per check and must return a new, empty store. Checks for
 * capabilities the store does not declare are skipped, and checks that those
 * capabilities are really absent run instead.
 */
export function runStoreConformance(
  factory: Factory<DocumentStore>,
  options: RunConformanceOptions = {},
): void {
  let seen: StoreCapabilities | undefined
  register(
    `store conformance${options.name ? `: ${options.name}` : ''}`,
    STORE_CHECKS,
    async () => {
      const store = await factory()
      store.bind?.({ schema: KIT_SCHEMA })
      return store
    },
    (store) => store.capabilities,
    options,
    (caps) => {
      seen ??= caps
    },
  )
  if (options.printCapabilities !== false)
    afterAll(() => {
      if (seen)
        console.log(`Capabilities${options.name ? ` of ${options.name}` : ''}:\n\n${capabilityTable(seen)}\n`)
    })
}

/** Registers the asset store conformance suite with Vitest. */
export function runAssetStoreConformance(
  factory: Factory<AssetStore>,
  options: RunConformanceOptions = {},
): void {
  register(
    `asset store conformance${options.name ? `: ${options.name}` : ''}`,
    ASSET_CHECKS,
    factory,
    (store) => store.capabilities,
    options,
  )
}
