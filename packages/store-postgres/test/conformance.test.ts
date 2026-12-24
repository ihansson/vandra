import { runStoreConformance } from '@vandracms/connector-testkit'
import { afterAll } from 'vitest'
import { closeDatabase, emptyStore, real } from './database.js'

afterAll(closeDatabase)

runStoreConformance(() => emptyStore(), { name: real ? 'postgres' : 'postgres (PGlite)', timeoutMs: 5000 })

runStoreConformance(() => emptyStore({ search: false }), {
  name: 'postgres without search',
  printCapabilities: false,
})
