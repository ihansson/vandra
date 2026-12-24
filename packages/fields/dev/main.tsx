/**
 * A harness for trying the inputs: the Studio on an in-memory store with one
 * type that uses every field in this package. `pnpm --filter @vandracms/fields dev`.
 */
import { createCore, defineSchema, defineType, f, LOCAL_ACTOR } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { createCoreAdapter, defineStudio, Studio } from '@vandracms/studio'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { colour, seo, slug, url } from '../src/index.js'
import { fieldsStudio } from '../src/studio/index.js'

const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'page',
      studio: { title: 'title' },
      fields: {
        title: f.string().required(),
        slug: slug({ source: 'title' }).required().unique(),
        path: slug({ segments: true, description: 'Where the page sits, such as docs/getting-started.' }),
        localSlug: slug({ source: 'title' }).localized(),
        accent: colour({ presets: ['#1f5fd0', '#e4572e', '#2e7d32'] }),
        overlay: colour({ alpha: true }),
        website: url(),
        link: url({ relative: true }),
        seo: seo(),
      },
    }),
  ],
})

const core = createCore({ schema, store: memoryStore() })
await core.call(
  'documents.create',
  { type: 'page', id: 'about', document: { title: 'Über uns & Team', accent: '#1f5fd0' } },
  { actor: LOCAL_ACTOR },
)
Object.assign(window, { __vandra: core })

const config = defineStudio({ plugins: [fieldsStudio()] })
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={createCoreAdapter(core)} config={config} title="Vandra fields" />
  </StrictMode>,
)
