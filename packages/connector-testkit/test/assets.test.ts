import { runAssetStoreConformance } from '../src/index.js'
import { referenceAssetStore } from './reference-asset-store.js'

runAssetStoreConformance(() => referenceAssetStore(), { name: 'reference' })
runAssetStoreConformance(() => referenceAssetStore({ signedUpload: true }), {
  name: 'reference with signed upload',
})
