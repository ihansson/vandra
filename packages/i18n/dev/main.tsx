/**
 * A harness for the translation workflow: the Studio on an in-memory store
 * with a type translated per document and a singleton with localised
 * fields, in three locales. `pnpm --filter @vandracms/i18n dev`, and the
 * browser checks in `e2e/` run against it.
 */
import { createCore, defineSchema, defineType, f, LOCAL_ACTOR } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { createCoreAdapter, defineStudio, Studio } from '@vandracms/studio'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { i18nStudio } from '../src/studio/index.js'

export const schema = defineSchema({
  locales: ['en', 'de', 'fr'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'page',
      localized: true,
      fields: {
        title: f.string().required(),
        intro: f.string().studio({ multiline: true }),
        body: f.richText(),
      },
    }),
    defineType({
      name: 'settings',
      singleton: true,
      fields: {
        siteName: f.string().required().localized(),
        tagline: f.string().localized(),
        launch: f.date(),
      },
    }),
    defineType({ name: 'person', fields: { name: f.string().required() } }),
  ],
})

const core = createCore({ schema, store: memoryStore() })
const as = { actor: LOCAL_ACTOR }
await core.call(
  'documents.create',
  { type: 'page', id: 'about', document: { title: 'About us', intro: 'Who we are.' } },
  as,
)
await core.call(
  'documents.createTranslation',
  { id: 'about', locale: 'de', document: { title: 'Über uns' } },
  as,
)
await core.call(
  'documents.create',
  { type: 'page', id: 'pricing', document: { title: 'Pricing', intro: 'Plans and prices.' } },
  as,
)
await core.call(
  'documents.create',
  {
    type: 'settings',
    id: 'settings',
    document: { siteName: { en: 'Acme', de: 'Acme' }, tagline: { en: 'We make things' } },
  },
  as,
)
await core.call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada' } }, as)
// The German about page goes out of date when the English one changes after it.
await new Promise((resolve) => setTimeout(resolve, 5))
await core.call(
  'documents.patch',
  { id: 'about', patch: [{ set: { path: ['intro'], value: 'Who we are, and what we do.' } }] },
  as,
)
Object.assign(window, { __vandra: core })

const config = defineStudio({ plugins: [i18nStudio({ schema })] })
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={createCoreAdapter(core)} config={config} title="Vandra translations" />
  </StrictMode>,
)
