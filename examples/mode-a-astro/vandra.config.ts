import { fsAssets } from '@vandra/assets-fs'
import { fsStore } from '@vandra/store-fs'
import { defineConfig } from 'vandra'
import { schema } from './schema'

/**
 * Local files (mode A): published content is committed in content/ and
 * published uploads in public/media/. Drafts and new uploads stay on this
 * machine in .vandra/ until they are published.
 *
 * A production build reads the files once, so it does not watch them.
 */
export default defineConfig({
  schema,
  store: fsStore({ dir: './content', watch: process.env.NODE_ENV !== 'production' }),
  assets: fsAssets({ dir: './public/media', baseUrl: '/media' }),
})
