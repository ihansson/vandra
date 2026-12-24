/**
 * A harness for comments: the Studio over HTTP against the server in
 * `server.ts`, which the Vite config mounts. `?as=ben` (or `ada`, `cleo`)
 * picks who is signed in, so two windows can be two people. The server
 * starts afresh only when the Vite server does.
 * `pnpm --filter @vandracms/comments dev`, and the browser checks in `e2e/`
 * run against it.
 */
import { createHttpAdapter, defineStudio, Studio, studioStrings } from '@vandracms/studio'
import { pseudoCatalogue } from '@vandracms/ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { COMMENTS_ENGLISH, commentsStudio } from '../src/studio/index.js'

const search = new URLSearchParams(location.search)
const who = search.get('as') ?? 'ada'
// `?locale=pseudo` shows every message pseudo-translated, so a word not in a catalogue stands out.
const pseudo = search.get('locale') === 'pseudo'
const adapter = createHttpAdapter({ url: location.origin, token: `dev-${who}` })
const config = defineStudio({
  plugins: [commentsStudio()],
  ...(pseudo
    ? { locale: 'en-XA', strings: { 'en-XA': pseudoCatalogue({ ...studioStrings, ...COMMENTS_ENGLISH }) } }
    : {}),
})
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={adapter} config={config} title="Vandra comments" />
  </StrictMode>,
)
