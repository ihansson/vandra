import { runQueryEquivalence } from '../../store-sql/test-support/equivalence.js'
import { sqliteStore } from '../src/index.js'

runQueryEquivalence({ name: 'sqlite', create: async () => sqliteStore({ path: ':memory:' }) })
