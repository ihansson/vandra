import { fieldsStudio } from '@vandracms/fields/studio'
import { pseudoCatalogue } from '@vandracms/ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createCoreAdapter, defineStudio, Studio, studioStrings } from '../src/index.js'
import { createDemo, directUploads } from './demo.js'

// `?drafts=off` runs the same Studio on a store that keeps no drafts.
const search = new URLSearchParams(window.location.search)
const drafts = search.get('drafts') !== 'off'
// `?locale=pseudo` shows every built-in message pseudo-translated, so a word not in the catalogue stands out.
const pseudo = search.get('locale') === 'pseudo'
const { core, transfer } = await createDemo({ drafts })
// For browser tests and for poking around in the console. `preview.html` reads drafts through it.
Object.assign(window, { __vandra: core, __directUploads: directUploads })

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio
      adapter={createCoreAdapter(core, { transfer })}
      config={defineStudio({
        plugins: [fieldsStudio()],
        ...(pseudo ? { locale: 'en-XA', strings: { 'en-XA': pseudoCatalogue(studioStrings) } } : {}),
      })}
      title="Vandra demo"
    />
  </StrictMode>,
)
