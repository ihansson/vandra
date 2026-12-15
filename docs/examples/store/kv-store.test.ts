import { runStoreConformance } from '@vandra/connector-testkit'
import { kvStore, memoryKv } from './kv-store.js'

// A new, empty store for every check.
runStoreConformance(() => kvStore({ kv: memoryKv() }))
