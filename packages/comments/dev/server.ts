/**
 * The harness's server: Vandra on an in-memory store with the comments
 * plugin, three people who sign in by a bearer token (`dev-ada`, `dev-ben`,
 * `dev-cleo`), and some content. Cleo may read and comment but not change
 * anything, so she cannot resolve. The Vite config mounts it under `/v1`,
 * so two browser windows signed in as two people see each other's comments
 * through the change feed.
 */
import { type Actor, defaultAccess, definePlugin, defineSchema, defineType, f } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { comments } from '../src/index.js'
import { commentsSchema } from '../src/schema.js'

export const PEOPLE: Record<string, Actor> = {
  ada: { id: 'dev:ada', kind: 'person', name: 'Ada Lovelace', claims: {} },
  ben: { id: 'dev:ben', kind: 'person', name: 'Ben Writer', claims: {} },
  cleo: { id: 'dev:cleo', kind: 'person', name: 'Cleo Reader', claims: {} },
}

const schema = defineSchema({
  types: [
    defineType({
      name: 'post',
      studio: { title: 'title' },
      fields: {
        title: f.string().required(),
        intro: f.string(),
        body: f.array(f.object({ caption: f.string() })),
      },
    }),
  ],
  plugins: [commentsSchema()],
})

const devAuth = definePlugin({
  name: 'dev-auth',
  auth: {
    async authenticate(request) {
      const token = request.headers.get('authorization')?.replace(/^Bearer dev-/, '')
      return (token && PEOPLE[token]) || null
    },
    resolveActors: (ids) =>
      Object.values(PEOPLE)
        .filter((actor) => ids.includes(actor.id))
        .map(({ id, name }) => ({ id, ...(name ? { name } : {}) })),
  },
})

/** What Cleo may not do: anything that changes content. */
const CHANGES =
  /^(documents\.(create|patch|publish|unpublish|delete|discardDraft|restore|createTranslation)|assets\.)/

const cleoReads = definePlugin({
  name: 'dev-roles',
  access: {
    permits: (actor, permission) =>
      defaultAccess().permits!(actor, permission) &&
      (actor.id !== PEOPLE.cleo!.id || !CHANGES.test(permission)),
  },
})

export async function createDevHandler() {
  const handler = createHandler(
    { schema, store: memoryStore(), plugins: [devAuth, cleoReads, comments()] },
    { mode: 'hosted' },
  )
  const { core } = handler.host
  const as = (who: string) => ({ actor: PEOPLE[who]! })
  await core.call(
    'documents.create',
    {
      type: 'post',
      id: 'hello',
      document: {
        title: 'Hello world',
        intro: 'A first post.',
        body: [
          { _key: 'one', caption: 'The first picture' },
          { _key: 'two', caption: 'The second picture' },
        ],
      },
    },
    as('ada'),
  )
  await core.call(
    'documents.patch',
    { id: 'hello', patch: [{ set: { path: ['intro'], value: 'A first post, edited.' } }] },
    as('ben'),
  )
  await core.call(
    'documents.create',
    { type: 'post', id: 'quiet', document: { title: 'Nothing said yet' } },
    as('ada'),
  )
  await core.call('comments.add', { document: 'hello', field: ['title'], text: 'Shorter title?' }, as('ben'))
  return handler
}
