import { fsAssets } from '@vandra/assets-fs'
import { fsStore } from '@vandra/store-fs'
import { defineConfig } from 'vandra'
import { schema } from './schema'

// Mode A, as in the starters: content in git, drafts and new uploads in .vandra/, published uploads in public/media/.
export default defineConfig({
  schema,
  store: fsStore({ dir: './content', watch: process.env.NODE_ENV !== 'production' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
})
