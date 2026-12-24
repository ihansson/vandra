/**
 * The implementation `@vandracms/store-sqlite` and `@vandracms/store-postgres`
 * share (spec section 06). Not published for direct use.
 */
export type { Row, SqlDriver, SqlExecutor } from './driver.js'
export { numbered } from './sql.js'
export {
  createSqlStore,
  retainHistory,
  type SqlHistoryOptions,
  type SqlStore,
  type SqlStoreOptions,
} from './store.js'
