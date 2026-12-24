/**
 * A harness for scheduled publishing: the Studio on an in-memory store with
 * the plugin's both halves. Its clock can be moved forward from a test
 * (`window.__vandraClock`), so a schedule can come due without waiting.
 * With `?author` in the address the person may not publish, so the
 * Schedule action is not offered. `pnpm --filter @vandracms/schedule dev`, and
 * the browser checks in `e2e/` run against it.
 */
import { createHost, definePlugin, defineSchema, defineType, f, LOCAL_ACTOR } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { createCoreAdapter, defineStudio, Studio } from '@vandracms/studio'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { schedule } from '../src/index.js'
import { scheduleSchema } from '../src/schema.js'
import { scheduleStudio } from '../src/studio/index.js'

const schema = defineSchema({
  types: [defineType({ name: 'post', fields: { title: f.string().required(), intro: f.string() } })],
  plugins: [scheduleSchema()],
})

const clock = { offset: 0 }
const author = new URLSearchParams(location.search).has('author')
// The harness's own content is put in place before the author's limits apply.
let seeding = true
const host = createHost(
  {
    schema,
    store: memoryStore(),
    plugins: [
      schedule({ now: () => Date.now() + clock.offset }),
      ...(author
        ? [
            definePlugin({
              name: 'authors-only',
              access: {
                permits: (_actor, permission) =>
                  seeding || (permission !== 'documents.publish' && permission !== 'documents.unpublish'),
              },
            }),
          ]
        : []),
    ],
  },
  { mode: 'local', now: () => Date.now() + clock.offset },
)
const core = host.core
const as = { actor: LOCAL_ACTOR }
await core.call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello world' } }, as)
await core.call('documents.create', { type: 'post', id: 'live', document: { title: 'Summer offer' } }, as)
await core.call('documents.publish', { documents: [{ id: 'live' }] }, as)
await core.call(
  'documents.create',
  { type: 'post', id: 'unfinished', document: { intro: 'No title yet' } },
  as,
)
seeding = false
Object.assign(window, { __vandra: core, __vandraClock: clock })

const config = defineStudio({ plugins: [scheduleStudio()] })
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Studio adapter={createCoreAdapter(core)} config={config} title="Vandra scheduled publishing" />
  </StrictMode>,
)
