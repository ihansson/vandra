import { runAssetStoreConformance } from '@vandracms/connector-testkit'
import { vercelBlobAssets } from '../src/index.js'
import { createFakeBlob } from './fake-blob.js'

// Each store its own Blob stores, so the checks do not see each other's files.
let n = 0
const fresh = () => {
  const fake = createFakeBlob({ pageSize: 2 })
  n++
  return {
    fake,
    publicToken: fake.createStore(`pub${n}`, 'public'),
    privateToken: fake.createStore(`priv${n}`, 'private'),
  }
}

runAssetStoreConformance(
  () => {
    const { fake, privateToken } = fresh()
    return vercelBlobAssets({ access: 'private', token: privateToken, client: fake.client })
  },
  { name: 'vercel blob, private store' },
)
runAssetStoreConformance(
  () => {
    const { fake, publicToken, privateToken } = fresh()
    return vercelBlobAssets({
      access: 'public',
      token: publicToken,
      staging: { token: privateToken },
      client: fake.client,
    })
  },
  { name: 'vercel blob, public store with a drafts store' },
)
runAssetStoreConformance(
  () => {
    const { fake, publicToken } = fresh()
    return vercelBlobAssets({ access: 'public', token: publicToken, staging: false, client: fake.client })
  },
  { name: 'vercel blob, public store, no staging' },
)
runAssetStoreConformance(
  () => {
    const { fake, privateToken } = fresh()
    return vercelBlobAssets({
      access: 'private',
      token: privateToken,
      staging: false,
      directUploads: false,
      client: fake.client,
    })
  },
  { name: 'vercel blob, private store, no staging or direct uploads' },
)
