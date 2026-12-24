import { runAssetStoreConformance } from '@vandracms/connector-testkit'
import { afterAll, beforeAll } from 'vitest'
import { s3Assets } from '../src/index.js'
import { type FakeS3, startFakeS3 } from './fake-s3.js'

let fake: FakeS3
let n = 0
beforeAll(async () => {
  fake = await startFakeS3()
})
afterAll(() => fake.close())

const base = () => ({
  bucket: 'site',
  endpoint: fake.endpoint,
  region: fake.region,
  credentials: fake.credentials,
  // Each store its own prefixes, so the checks do not see each other's files.
  prefix: `run-${++n}/media/`,
  stagingPrefix: `run-${n}/staging/`,
})

runAssetStoreConformance(() => s3Assets(base()), { name: 's3, signed reads, staging' })
runAssetStoreConformance(() => s3Assets({ ...base(), publicUrl: 'https://media.example.com' }), {
  name: 's3, public URL',
})
runAssetStoreConformance(
  () => {
    const { stagingPrefix: _, ...options } = base()
    return s3Assets({ ...options, staging: false })
  },
  { name: 's3, no staging' },
)
runAssetStoreConformance(() => s3Assets({ ...base(), stagingBucket: 'private' }), {
  name: 's3, staging bucket',
})
