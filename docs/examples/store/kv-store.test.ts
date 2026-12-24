import { runStoreConformance } from '@vandracms/connector-testkit'
import { kvStore, memoryKv } from './kv-store.js'

// A new, empty store for every check.
runStoreConformance(() => kvStore({ kv: memoryKv() }))
