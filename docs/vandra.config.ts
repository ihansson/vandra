import { fsAssets } from '@vandracms/assets-fs'
import { fsStore } from '@vandracms/store-fs'
import { defineConfig } from 'vandra'
import { schema } from './schema'

// Mode A, as in the starters: content in git, drafts and new uploads in .vandra/, published uploads in public/media/.
export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
})
