import { afterAll } from 'vitest'
import { runQueryEquivalence } from '../../store-sql/test-support/equivalence.js'
import { closeDatabase, emptyStore, real } from './database.js'

afterAll(closeDatabase)

runQueryEquivalence({ name: real ? 'postgres' : 'postgres (PGlite)', create: () => emptyStore() })
