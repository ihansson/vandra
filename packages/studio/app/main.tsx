import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createCoreAdapter, Studio } from '../src/index.js'
import { createDemo } from './demo.js'

// `?drafts=off` runs the same Studio on a store that keeps no drafts.
const drafts = new URLSearchParams(window.location.search).get('drafts') !== 'off'
const { core } = await createDemo({ drafts })
// For browser tests and for poking around in the console.
Object.assign(window, { __vandra: core })

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={createCoreAdapter(core)} title="Vandra demo" />
  </StrictMode>,
)
