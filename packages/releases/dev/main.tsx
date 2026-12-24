/**
 * A harness for releases: the Studio over HTTP against the server in
 * `server.ts`, which the Vite config mounts. `?as=ben` (or `ada`) picks who
 * is signed in: Ada may do anything, Ben may write but not publish. The
 * server starts afresh only when the Vite server does.
 * `pnpm --filter @vandracms/releases dev`, and the browser checks in `e2e/`
 * run against it.
 */
import { scheduleStudio } from '@vandracms/schedule/studio'
import { createHttpAdapter, defineStudio, Studio, studioStrings } from '@vandracms/studio'
import { pseudoCatalogue } from '@vandracms/ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RELEASES_ENGLISH, releasesStudio } from '../src/studio/index.js'

const search = new URLSearchParams(location.search)
const who = search.get('as') ?? 'ada'
// `?locale=pseudo` shows every message pseudo-translated, so a word not in a catalogue stands out.
const pseudo = search.get('locale') === 'pseudo'
const adapter = createHttpAdapter({ url: location.origin, token: `dev-${who}` })
const config = defineStudio({
  plugins: [releasesStudio(), scheduleStudio()],
  ...(pseudo
    ? { locale: 'en-XA', strings: { 'en-XA': pseudoCatalogue({ ...studioStrings, ...RELEASES_ENGLISH }) } }
    : {}),
})
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={adapter} config={config} title="Vandra releases" />
  </StrictMode>,
)
