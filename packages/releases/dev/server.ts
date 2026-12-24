/**
 * The harness's server: Vandra on an in-memory store with the releases and
 * schedule plugins, preview links signed for a site at `/site/`, two people
 * who sign in by a bearer token (`dev-ada`, `dev-ben`), and some content:
 * a person, a post by them and a page that features the post, all new
 * drafts that reference each other, and a post that cannot be published.
 * Ben may write but not publish. The Vite config mounts it under `/v1`.
 */
import { type Actor, defaultAccess, definePlugin, defineSchema, defineType, f } from '@vandracms/core'
import { schedule } from '@vandracms/schedule'
import { scheduleSchema } from '@vandracms/schedule/schema'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { releases } from '../src/index.js'
import { releasesSchema } from '../src/schema.js'

export const PEOPLE: Record<string, Actor> = {
  ada: { id: 'dev:ada', kind: 'person', name: 'Ada Lovelace', claims: {} },
  ben: { id: 'dev:ben', kind: 'person', name: 'Ben Writer', claims: {} },
}

const schema = defineSchema({
  types: [
    defineType({ name: 'person', studio: { title: 'name' }, fields: { name: f.string().required() } }),
    defineType({
      name: 'post',
      studio: { title: 'title' },
      fields: { title: f.string().required(), slug: f.string(), author: f.reference('person').required() },
    }),
    defineType({
      name: 'page',
      studio: { title: 'title' },
      fields: { title: f.string().required(), slug: f.string(), featured: f.reference('post') },
    }),
  ],
  plugins: [releasesSchema(), scheduleSchema()],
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

const benWrites = definePlugin({
  name: 'dev-roles',
  access: {
    permits: (actor, permission) =>
      defaultAccess().permits!(actor, permission) &&
      (actor.id !== PEOPLE.ben!.id || !/^(documents\.(publish|unpublish)|schedule\.)/.test(permission)),
  },
})

export async function createDevHandler() {
  const handler = createHandler(
    {
      schema,
      store: memoryStore(),
      plugins: [devAuth, benWrites, releases(), schedule()],
      preview: {
        secret: 'a-development-secret-of-at-least-32-characters',
        urls: {
          post: (doc) => (doc.slug ? `/site/blog/${doc.slug}` : null),
          page: (doc) => `/site/${doc.slug ?? ''}`,
        },
      },
    },
    { mode: 'hosted' },
  )
  const { core } = handler.host
  const as = { actor: PEOPLE.ada! }
  await core.call('documents.create', { type: 'person', id: 'grace', document: { name: 'Grace Hopper' } }, as)
  await core.call(
    'documents.create',
    {
      type: 'post',
      id: 'hello',
      document: { title: 'Hello world', slug: 'hello', author: { _ref: 'grace' } },
    },
    as,
  )
  await core.call(
    'documents.create',
    { type: 'page', id: 'home', document: { title: 'Home page', slug: 'home', featured: { _ref: 'hello' } } },
    as,
  )
  await core.call(
    'documents.create',
    { type: 'post', id: 'draft', document: { title: 'Half written', slug: 'half' } },
    as,
  )
  await core.call('documents.create', { type: 'person', id: 'alan', document: { name: 'Alan Turing' } }, as)
  return handler
}
