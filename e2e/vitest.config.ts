import { defineConfig, mergeConfig } from 'vitest/config'
import shared from '../vitest.shared.ts'

// Every mode starts real server processes, and PGlite takes seconds to start
// when the whole repository is tested at once.
export default mergeConfig(
  shared,
  defineConfig({ test: { testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false } }),
)
