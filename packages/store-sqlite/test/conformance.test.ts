import { runStoreConformance } from '@vandracms/connector-testkit'
import { sqliteStore } from '../src/index.js'

runStoreConformance(() => sqliteStore({ path: ':memory:' }), { name: 'sqlite' })

runStoreConformance(() => sqliteStore({ path: ':memory:', search: false, tablePrefix: 'cms_' }), {
  name: 'sqlite without search, with a table prefix',
  printCapabilities: false,
})
