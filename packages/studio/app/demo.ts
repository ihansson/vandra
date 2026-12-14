/**
 * The demo project the development harness runs on: a small marketing site
 * that uses every field kind the Studio has an input for.
 */
import { type Core, createCore, defineSchema, defineType, f, LOCAL_ACTOR, type StoredDocument } from '@vandra/core'
import { memoryStore } from '@vandra/store-memory'

const link = f.object({ href: f.string().required().describe('A path such as /pricing, or a full address.') })
const callToAction = f.object({
  label: f.string().required(),
  page: f.reference('page').describe('Where the button leads.'),
})

export const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'post',
      description: 'An article on the blog.',
      studio: { title: 'title' },
      fields: {
        title: f.string().required().max(80),
        slug: f.string().required().unique().describe('The last part of the address, such as hello-world.'),
        status: f.enum(['idea', 'writing', 'done']).default('idea'),
        featured: f.boolean().describe('Show this post at the top of the blog.'),
        publishedAt: f.datetime(),
        author: f.reference('person').required(),
        cover: f.asset(),
        excerpt: f.string().max(200).studio({ multiline: true }).describe('One or two sentences for lists and search results.'),
        tags: f.array(f.string()),
        body: f.richText({
          styles: ['normal', 'h2', 'h3', 'blockquote'],
          lists: ['bullet', 'number'],
          decorators: ['strong', 'em', 'code'],
          annotations: { link },
          blocks: { callToAction },
        }),
      },
    }),
    defineType({
      name: 'page',
      description: 'A landing page built from blocks. Each language is written and published on its own.',
      localized: true,
      fields: {
        title: f.string().required(),
        blocks: f.array(
          f.union({
            hero: f.object({
              heading: f.string().required(),
              text: f.string().studio({ multiline: true }),
              image: f.asset(),
            }),
            quote: f.object({ text: f.string().required().studio({ multiline: true }), by: f.string() }),
            features: f.object({
              heading: f.string(),
              items: f.array(f.object({ title: f.string().required(), text: f.string() })),
            }),
          }),
        ),
      },
    }),
    defineType({
      name: 'person',
      fields: {
        name: f.string().required(),
        role: f.string(),
        photo: f.asset(),
      },
    }),
    defineType({
      name: 'settings',
      description: 'Site-wide settings. There is exactly one of these.',
      singleton: true,
      fields: {
        siteName: f.string().required().localized(),
        navigation: f.array(f.object({ label: f.string().required(), page: f.reference('page') })),
        related: f.array(f.reference(['post', 'page'])).describe('Shown in the footer.'),
        launch: f.date(),
        visitorsPerMonth: f.number().min(0),
      },
    }),
  ],
})

const swatch = (colour: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${colour}"/></svg>`)}`

const stamp = { _rev: 'seed', _createdAt: '2026-12-01T09:00:00.000Z', _updatedAt: '2026-12-01T09:00:00.000Z', _updatedBy: 'system' }

const assets: StoredDocument[] = [
  { ...stamp, _id: 'asset-team', _type: 'vandra.asset', filename: 'team.jpg', mimeType: 'image/jpeg', size: 482113, hash: 'sha256:01', width: 2400, height: 1600, lqip: swatch('#7aa7ff'), alt: 'The team at the 2026 offsite' },
  { ...stamp, _id: 'asset-desk', _type: 'vandra.asset', filename: 'desk.jpg', mimeType: 'image/jpeg', size: 201776, hash: 'sha256:02', width: 1600, height: 1200, lqip: swatch('#e0a458') },
  { ...stamp, _id: 'asset-terms', _type: 'vandra.asset', filename: 'terms.pdf', mimeType: 'application/pdf', size: 88213, hash: 'sha256:03' },
]

export interface Demo {
  core: Core
}

/** A core instance on a memory store, with a few documents in it. `drafts: false` shows the Studio on a store without drafts. */
export async function createDemo(options: { drafts?: boolean } = {}): Promise<Demo> {
  const store = memoryStore({ documents: assets, capabilities: { drafts: options.drafts ?? true } })
  const core = createCore({ schema, store })
  const actor = LOCAL_ACTOR
  const create = async (type: string, id: string, document: Record<string, unknown>, locale?: string) => {
    await core.call('documents.create', { type, id, document, ...(locale ? { locale } : {}) }, { actor })
    return id
  }
  const drafts = options.drafts ?? true
  const publish = async (ids: string[]) => {
    if (drafts) await core.call('documents.publish', { documents: ids.map((id) => ({ id })) }, { actor })
  }

  await create('person', 'ada', { name: 'Ada Lovelace', role: 'Editor', photo: { _ref: 'asset-desk' } })
  await create('person', 'grace', { name: 'Grace Hopper', role: 'Writer' })
  await create(
    'page',
    'home',
    {
      title: 'Home',
      blocks: [
        { _type: 'hero', heading: 'Welcome', text: 'A site edited in Vandra.', image: { _ref: 'asset-team', alt: '' } },
        { _type: 'quote', text: 'It works.', by: 'Ada' },
        { _type: 'features', heading: 'Why', items: [{ title: 'Typed', text: 'Queries are checked against the schema.' }] },
      ],
    },
    'en',
  )
  await create('page', 'signup', { title: 'Sign up' }, 'en')
  await create('post', 'hello-world', {
    title: 'Hello, world',
    slug: 'hello-world',
    status: 'done',
    featured: true,
    publishedAt: '2026-12-01T09:00:00.000Z',
    author: { _ref: 'ada' },
    cover: { _ref: 'asset-team', alt: 'Ada at her desk' },
    excerpt: 'The first post.',
    tags: ['news'],
    body: [
      { _type: 'block', style: 'h2', markDefs: [], children: [{ _type: 'span', text: 'Pricing', marks: [] }] },
      {
        _type: 'block',
        style: 'normal',
        markDefs: [{ _type: 'link', _key: 'm1', href: '/pricing' }],
        children: [
          { _type: 'span', text: 'See the ', marks: [] },
          { _type: 'span', text: 'full list', marks: ['strong', 'm1'] },
          { _type: 'span', text: ' before you choose.', marks: [] },
        ],
      },
      { _type: 'callToAction', label: 'Start now', page: { _ref: 'signup' } },
    ],
  })
  await create('settings', 'settings', { siteName: { en: 'Example', de: 'Beispiel' }, navigation: [{ label: 'Home', page: { _ref: 'home' } }] })
  await publish(['ada', 'grace', 'home', 'signup', 'hello-world', 'settings'])
  // One document left as an unfinished draft, where the store can hold one.
  if (drafts) await create('post', 'second-post', { title: 'A second post', status: 'writing' })
  for (let n = 1; n <= 30; n++) await create('person', `guest-${String(n).padStart(2, '0')}`, { name: `Guest writer ${n}`, role: 'Guest' })
  await publish(Array.from({ length: 30 }, (_, n) => `guest-${String(n + 1).padStart(2, '0')}`))
  return { core }
}
