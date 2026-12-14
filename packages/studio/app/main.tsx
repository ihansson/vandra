import { fieldsStudio } from '@vandra/fields/studio'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createCoreAdapter, defineStudio, Studio } from '../src/index.js'
import { createDemo, directUploads } from './demo.js'

// `?drafts=off` runs the same Studio on a store that keeps no drafts.
const drafts = new URLSearchParams(window.location.search).get('drafts') !== 'off'
const { core, transfer } = await createDemo({ drafts })
// For browser tests and for poking around in the console. `preview.html` reads drafts through it.
Object.assign(window, { __vandra: core, __directUploads: directUploads })

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio
      adapter={createCoreAdapter(core, { transfer })}
      config={defineStudio({ plugins: [fieldsStudio()] })}
      title="Vandra demo"
    />
  </StrictMode>,
)
