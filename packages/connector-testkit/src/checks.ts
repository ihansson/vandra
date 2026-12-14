/**
 * The conformance checks without a test runner, for scripts, CI badges and
 * runners other than Vitest.
 */

export { ConformanceError } from './assert.js'
export { ASSET_CHECKS, type AssetCheck } from './asset-checks.js'
export { makeDoc } from './fixtures.js'
export {
  type CheckOutcome,
  type ConformanceOptions,
  type ConformanceReport,
  capabilityTable,
  checkAssetStore,
  checkStore,
  type Factory,
} from './report.js'
export {
  CAPABILITY_METHODS,
  CAPABILITY_NAMES,
  type CheckEnv,
  STORE_CHECKS,
  type StoreCheck,
} from './store-checks.js'
