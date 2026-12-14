/**
 * The entry of the prebuilt Studio (spec section 08): what `vandra dev` and
 * the server serve as static files when a project has no Studio plugins. It
 * talks to the server it was loaded from, and to nothing else. The inputs of
 * `@vandra/fields` are built in, since a project using them would otherwise
 * need a Studio build of its own for the commonest field types.
 */
import { fieldsStudio } from '@vandra/fields/studio'
import { defineStudio } from '../define.js'
import { createHttpAdapter } from '../http.js'
import { mountStudio } from '../mount.js'

const mounted = document.querySelector<HTMLMetaElement>('meta[name="vandra-api"]')?.content ?? ''
const url = new URL(mounted || '/', window.location.origin).href

mountStudio(document.getElementById('root') as HTMLElement, {
  // Same-origin cookies carry a hosted login. A local server needs none.
  adapter: createHttpAdapter({ url, credentials: 'same-origin' }),
  config: defineStudio({ plugins: [fieldsStudio()] }),
})
