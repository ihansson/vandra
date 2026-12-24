import { fsAssets } from '@vandracms/assets-fs'
import { fsStore } from '@vandracms/store-fs'
import { defineConfig } from 'vandra'
import { schema } from './schema'

/**
 * Local files (mode A): published content is committed in content/ and
 * published uploads in public/media/. Drafts and new uploads stay on this
 * machine in .vandra/ until they are published.
 */
export default defineConfig({
  schema,
  store: fsStore({ dir: './content' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
})
