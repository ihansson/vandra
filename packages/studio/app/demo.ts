/**
 * The demo project the development harness runs on: a small marketing site
 * that uses every field kind the Studio has an input for.
 */
import {
  type Actor,
  type AssetStore,
  type Core,
  createCore,
  defineSchema,
  defineType,
  f,
  LOCAL_ACTOR,
  type StandardSchemaV1,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import type { StudioAdapter } from '../src/adapter.js'

// A link goes to an address or, with the reference beside it, to a document on the site.
const link = f.object({
  href: f.string().describe('A path such as /pricing, or a full address.'),
  document: f.reference(['post', 'page']),
})
const callToAction = f.object({
  label: f.string().required(),
  page: f.reference('page').describe('Where the button leads.'),
})

/** A warning when a string is longer than `max`: a Standard Schema validator, as Zod or Valibot would give. */
const atMost = (max: number, message: string): StandardSchemaV1<string> => ({
  '~standard': {
    version: 1,
    vendor: 'demo',
    validate: (value) =>
      typeof value === 'string' && [...value].length > max
        ? { issues: [{ message }] }
        : { value: value as string },
  },
})

export const schema = defineSchema({
  studio: { typeGroups: [{ name: 'site', title: 'Site', types: ['page', 'settings'] }] },
  locales: ['en', 'de'],
  defaultLocale: 'en',
  types: [
    defineType({
      name: 'post',
      description: 'An article on the blog.',
      studio: {
        title: 'title',
        groups: [
          { name: 'content', title: 'Content', fields: ['title', 'slug', 'excerpt', 'body'] },
          {
            name: 'details',
            title: 'Details',
            description: 'Where and when the post appears.',
            fields: ['status', 'featured', 'publishedAt', 'author', 'cover', 'tags', 'kind', 'linkUrl'],
          },
          { name: 'search', title: 'Search', fields: ['seoTitle'], collapsed: true },
        ],
      },
      fields: {
        title: f.string().required().max(80),
        slug: f.string().required().unique().describe('The last part of the address, such as hello-world.'),
        status: f.enum(['idea', 'writing', 'done']).default('idea'),
        featured: f.boolean().describe('Show this post at the top of the blog.'),
        publishedAt: f.datetime(),
        author: f.reference('person').required(),
        cover: f.asset(),
        excerpt: f
          .string()
          .max(200)
          .studio({ multiline: true })
          .describe('One or two sentences for lists and search results.'),
        tags: f.array(f.string()),
        kind: f.enum(['article', 'link']).default('article').describe('A link post points somewhere else.'),
        linkUrl: f
          .string()
          .hidden({ kind: { ne: 'link' } })
          .requiredWhen({ kind: 'link' })
          .describe('Where a link post points.'),
        seoTitle: f
          .string()
          .warn(atMost(60, 'Search engines cut titles after 60 characters.'))
          .describe('The title search engines show. Leave it empty to use the title.'),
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
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${colour}"/></svg>`)}`

/** Where the harness's asset store signs direct uploads to. `transfer` below is what receives them. */
const DIRECT = 'demo-upload:'

/**
 * An asset store that keeps files in the page, served as object URLs. It
 * takes direct uploads, which `transfer` carries in the page. For the
 * harness only.
 */
function pageAssets(): { store: AssetStore; transfer: NonNullable<StudioAdapter['transfer']> } {
  const files = new Map<string, { bytes: Uint8Array; url: string }>()
  const keep = (key: string, bytes: Uint8Array, mimeType: string) => {
    if (files.has(key)) return
    files.set(key, { bytes, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeType })) })
  }
  const store: AssetStore = {
    name: 'page',
    capabilities: { signedUpload: true },
    async signedUploadUrl(key, meta) {
      return { url: DIRECT + key, method: 'PUT', headers: { 'Content-Type': meta.mimeType } }
    },
    async stat(key) {
      const file = files.get(key)
      return file ? { size: file.bytes.byteLength } : null
    },
    async put(key, body, meta) {
      if (files.has(key)) return
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer())
      keep(key, bytes, meta.mimeType)
    },
    async get(key) {
      const file = files.get(key)
      return file ? new Blob([file.bytes as BlobPart]).stream() : null
    },
    async delete(key) {
      files.delete(key)
    },
    async url(key) {
      return files.get(key)?.url ?? `/missing/${key}`
    },
  }
  directUploads.length = 0
  const transfer: NonNullable<StudioAdapter['transfer']> = async (request, file) => {
    if (!request.url.startsWith(DIRECT)) throw new Error(`Not an address of this store: ${request.url}`)
    directUploads.push(request.url.slice(DIRECT.length))
    keep(request.url.slice(DIRECT.length), new Uint8Array(await file.arrayBuffer()), file.type)
  }
  return { store, transfer }
}

/** The keys of files sent straight to the harness's asset store, for the browser checks. */
export const directUploads: string[] = []

/** People who have edited the demo content, as an auth plugin would name them. */
const PEOPLE: Record<string, string> = {
  local: 'Sam Rivera',
  'github:1936': 'Margaret Hamilton',
}

/** The names `actors.resolve` gives, as a plugin host would answer from its auth plugins. */
export const resolveActors = async (ids: readonly string[]) =>
  ids.filter((id) => PEOPLE[id]).map((id) => ({ id, name: PEOPLE[id] as string }))

const MARGARET: Actor = { id: 'github:1936', kind: 'person', name: 'Margaret Hamilton', claims: {} }
const AGENT: Actor = { id: 'local:mcp', kind: 'agent', claims: {} }

export interface Demo {
  core: Core
  /** Carries direct uploads to the harness's asset store. */
  transfer: NonNullable<StudioAdapter['transfer']>
}

/** A core instance on a memory store, with a few documents in it. `drafts: false` shows the Studio on a store without drafts. */
export async function createDemo(options: { drafts?: boolean } = {}): Promise<Demo> {
  const store = memoryStore({ capabilities: { drafts: options.drafts ?? true } })
  const assets = pageAssets()
  const core = createCore({
    schema,
    store,
    assets: assets.store,
    resolveActors,
    // The harness's "site" is `preview.html`, which reads the draft with the token (spec section 09).
    preview: {
      urls: {
        post: (doc) => (doc.slug ? `/preview.html?slug=${encodeURIComponent(String(doc.slug))}` : null),
      },
      secret: 'the harness preview secret, not a real one',
    },
  })
  const actor = LOCAL_ACTOR
  const create = async (type: string, id: string, document: Record<string, unknown>, locale?: string) => {
    await core.call('documents.create', { type, id, document, ...(locale ? { locale } : {}) }, { actor })
    return id
  }
  const drafts = options.drafts ?? true
  const publish = async (ids: string[]) => {
    if (drafts) await core.call('documents.publish', { documents: ids.map((id) => ({ id })) }, { actor })
  }

  const upload = (id: string, filename: string, base64: string, fields: Record<string, unknown> = {}) =>
    core.call('assets.upload', { id, filename, base64, fields }, { actor })
  await upload('asset-team', 'team.svg', swatch('#7aa7ff'), {
    alt: 'The team at the 2026 offsite',
    width: 400,
    height: 300,
  })
  await upload('asset-desk', 'desk.svg', swatch('#e0a458'), { width: 400, height: 300 })
  await upload('asset-terms', 'terms.txt', btoa('Terms and conditions.'))

  await create('person', 'ada', { name: 'Ada Lovelace', role: 'Editor', photo: { _ref: 'asset-desk' } })
  await create('person', 'grace', { name: 'Grace Hopper', role: 'Writer' })
  await create(
    'page',
    'home',
    {
      title: 'Home',
      blocks: [
        {
          _type: 'hero',
          heading: 'Welcome',
          text: 'A site edited in Vandra.',
          image: { _ref: 'asset-team', alt: '' },
        },
        { _type: 'quote', text: 'It works.', by: 'Ada' },
        {
          _type: 'features',
          heading: 'Why',
          items: [{ title: 'Typed', text: 'Queries are checked against the schema.' }],
        },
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
      {
        _type: 'block',
        style: 'h2',
        markDefs: [],
        children: [{ _type: 'span', text: 'Pricing', marks: [] }],
      },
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
  await create('settings', 'settings', {
    siteName: { en: 'Example', de: 'Beispiel' },
    navigation: [{ label: 'Home', page: { _ref: 'home' } }],
  })
  await publish(['ada', 'grace', 'home', 'signup', 'hello-world', 'settings'])
  // A little history by other people, which ends where it started.
  const edit = (id: string, path: string[], value: unknown, by: Actor) =>
    core.call('documents.patch', { id, patch: [{ set: { path, value } }] }, { actor: by })
  await edit('ada', ['role'], 'Editor at large', AGENT)
  await edit('ada', ['role'], 'Editor', MARGARET)
  if (drafts) await core.call('documents.publish', { documents: [{ id: 'ada' }] }, { actor: MARGARET })
  // One document left as an unfinished draft, where the store can hold one.
  if (drafts) await create('post', 'second-post', { title: 'A second post', status: 'writing' })
  for (let n = 1; n <= 30; n++)
    await create('person', `guest-${String(n).padStart(2, '0')}`, {
      name: `Guest writer ${n}`,
      role: 'Guest',
    })
  await publish(Array.from({ length: 30 }, (_, n) => `guest-${String(n + 1).padStart(2, '0')}`))
  return { core, transfer: assets.transfer }
}
