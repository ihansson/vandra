import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAssetStoreConformance } from '@vandracms/connector-testkit'
import { afterAll } from 'vitest'
import { fsAssets } from '../src/index.js'

const root = mkdtempSync(join(tmpdir(), 'vandra-assets-fs-'))
let n = 0
afterAll(() => rm(root, { recursive: true, force: true }))

runAssetStoreConformance(
  () => {
    const dir = join(root, `store-${++n}`)
    return fsAssets({ dir: join(dir, 'media'), stagingDir: join(dir, 'staging'), baseUrl: '/media' })
  },
  {
    name: 'fs',
  },
)
