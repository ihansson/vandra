import { memoryStore } from '@vandracms/store-memory'
import { runStoreConformance } from '../src/index.js'

runStoreConformance(() => memoryStore(), { name: 'memory' })

runStoreConformance(
  () =>
    memoryStore({
      capabilities: { transactions: false, drafts: false, history: false, watch: false, version: false },
    }),
  { name: 'memory with every capability off', printCapabilities: false },
)

runStoreConformance(() => memoryStore({ capabilities: { transactions: false } }), {
  name: 'memory without transactions',
  printCapabilities: false,
})

runStoreConformance(() => memoryStore({ capabilities: { drafts: false } }), {
  name: 'memory without drafts',
  printCapabilities: false,
})
