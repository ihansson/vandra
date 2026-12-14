/**
 * Content for the engine tests, written against the reference schema, and a
 * small store that holds it. The store is deliberately minimal: `get` and
 * `list`, plus whichever optional parts a test switches on.
 */
import {
  type AssetStore,
  type DocumentStore,
  NO_CAPABILITIES,
  type Perspective,
  type Query,
  STORE_API_VERSION,
  type StoreCapabilities,
  type StoredDocument,
  type StoreQueryResult,
  type Unsupported,
} from '../../src/index.js'

export function doc(id: string, type: string, fields: Record<string, unknown> = {}): StoredDocument {
  return {
    _id: id,
    _type: type,
    _rev: `rev-${id}`,
    _createdAt: '2026-01-01T00:00:00.000Z',
    _updatedAt: '2026-01-02T00:00:00.000Z',
    _updatedBy: 'test',
    ...fields,
  }
}

const span = (key: string, text: string, marks: string[] = []) => ({ _type: 'span', _key: key, text, marks })

export const published: StoredDocument[] = [
  doc('img1', 'vandra.asset', {
    filename: 'Team.JPG',
    mimeType: 'image/jpeg',
    size: 1000,
    hash: 'sha256:abc123',
    width: 2400,
    height: 1600,
    alt: 'The team',
    credit: 'Jo',
  }),
  doc('ada', 'person', {
    name: 'Ada Lovelace',
    photo: { _ref: 'img1', hotspot: { x: 0.4, y: 0.3 } },
    employer: { _ref: 'acme' },
    favouritePost: { _ref: 'gone' },
  }),
  doc('grace', 'person', { name: 'Grace Hopper' }),
  doc('acme', 'organisation', { legalName: 'Acme Ltd', founder: { _ref: 'ada' } }),
  doc('hello', 'post', {
    _locale: 'en',
    _translationKey: 'hello',
    _createdAt: '2026-01-05T00:00:00.000Z',
    title: 'Hello, world',
    slug: 'hello',
    publishedAt: '2026-01-10T09:00:00.000Z',
    status: 'done',
    rating: 5,
    featured: true,
    tags: ['intro', 'news'],
    author: { _ref: 'ada' },
    owner: { _ref: 'acme' },
    coAuthors: [{ _ref: 'grace', _key: 'c1' }],
    seo: { title: 'Hello SEO' },
    body: [
      {
        _type: 'block',
        _key: 'b1',
        style: 'normal',
        children: [span('s1', 'Read '), span('s2', 'about us', ['m1']), span('s3', ' or elsewhere', ['m2'])],
        markDefs: [
          { _type: 'internalLink', _key: 'm1', target: { _ref: 'about' } },
          { _type: 'link', _key: 'm2', href: 'https://example.com' },
        ],
      },
      { _type: 'callToAction', _key: 'b2', label: 'Start', page: { _ref: 'about' } },
      { _type: 'retired', _key: 'b3', note: 'no longer in the schema' },
    ],
    blocks: [
      { _type: 'hero', _key: 'h1', heading: 'Welcome', image: { _ref: 'img1', alt: 'Hero alt' } },
      { _type: 'quote', _key: 'q1', text: 'It works.', by: 'Ada' },
    ],
    legacy: 'a field the schema no longer has',
  }),
  doc('hello-de', 'post', {
    _locale: 'de',
    _translationKey: 'hello',
    title: 'Hallo, Welt',
    slug: 'hallo',
    publishedAt: '2026-01-12T09:00:00.000Z',
    status: 'done',
    rating: 4,
    author: { _ref: 'ada' },
  }),
  doc('second', 'post', {
    _locale: 'en',
    _translationKey: 'second',
    title: 'Second post',
    slug: 'second',
    publishedAt: '2026-02-01T09:00:00.000Z',
    status: 'writing',
    rating: 3,
    tags: ['news'],
    author: { _ref: 'grace' },
    owner: { _ref: 'grace' },
  }),
  doc('third-fr', 'post', {
    _locale: 'fr',
    _translationKey: 'third',
    title: 'Troisième',
    slug: 'troisieme',
    status: 'idea',
    author: { _ref: 'grace' },
    coAuthors: [{ _ref: 'ada', _key: 'c1' }],
  }),
  doc('about', 'page', {
    title: { en: 'About', de: 'Über uns' },
    subtitle: { fr: 'En bref' },
    slug: 'about',
    featuredPost: { _ref: 'hello' },
    cover: {
      _ref: 'img1',
      alt: 'Cover alt',
      caption: 'At the offsite',
      crop: { top: 0, bottom: 0.2, left: 0, right: 0 },
    },
    blocks: [
      { _type: 'hero', _key: 'k1', heading: 'About us', image: { _ref: 'img1' } },
      {
        _type: 'teamList',
        _key: 'k2',
        title: 'Team',
        members: [
          { _ref: 'ada', _key: 'm1' },
          { _ref: 'nobody', _key: 'm2' },
          { _ref: 'grace', _key: 'm3' },
        ],
      },
      { _type: 'quote', _key: 'k3', text: 'Nice.' },
    ],
  }),
  doc('pricing', 'page', {
    title: { en: 'Pricing' },
    slug: 'pricing',
    parent: { _ref: 'about' },
    featuredPost: { _ref: 'third-fr' },
  }),
  doc('settings', 'settings', { siteName: 'Vandra', tagline: { en: 'Content', de: 'Inhalt' } }),
]

export const drafts: StoredDocument[] = [
  doc('about', 'page', {
    _baseRev: 'rev-about',
    title: { en: 'About (draft)', de: 'Über uns' },
    slug: 'about',
    featuredPost: { _ref: 'hello' },
  }),
  doc('wip', 'page', { slug: 'wip' }),
]

export interface TestStore extends DocumentStore {
  /** Add or replace a copy, and report it through `watch` when that is on. */
  put(doc: StoredDocument, perspective?: Perspective): void
  remove(id: string, perspective?: Perspective): void
  /** How many times `list` has been called. */
  lists: number
  /** The queries pushed down through `query`. */
  pushed: Query[]
}

export interface TestStoreOptions {
  published?: StoredDocument[]
  drafts?: StoredDocument[]
  capabilities?: Partial<StoreCapabilities>
  /** Makes the store declare `query` and answer with this. */
  query?: (q: Query, store: TestStore) => StoreQueryResult | Unsupported
}

export function testStore(options: TestStoreOptions = {}): TestStore {
  const copies: Record<Perspective, Map<string, StoredDocument>> = { published: new Map(), draft: new Map() }
  for (const item of options.published ?? published) copies.published.set(item._id, structuredClone(item))
  for (const item of options.drafts ?? drafts) copies.draft.set(item._id, structuredClone(item))
  const capabilities: StoreCapabilities = {
    ...NO_CAPABILITIES,
    drafts: true,
    query: Boolean(options.query),
    ...options.capabilities,
  }
  const listeners = new Set<(ids: string[]) => void>()
  let version = 0
  const changed = (id: string) => {
    version++
    for (const listener of listeners) listener([id])
  }

  const store: TestStore = {
    name: 'test',
    apiVersion: STORE_API_VERSION,
    capabilities,
    lists: 0,
    pushed: [],
    async get(ids, opts) {
      return ids.map((id) => copies[opts?.perspective ?? 'published'].get(id) ?? null)
    },
    async *list(type, opts) {
      store.lists++
      for (const item of copies[opts?.perspective ?? 'published'].values())
        if (type === null || item._type === type) yield item
    },
    async write() {
      throw new Error('The test store is written through put().')
    },
    put(item, perspective = 'published') {
      copies[perspective].set(item._id, structuredClone(item))
      changed(item._id)
    },
    remove(id, perspective = 'published') {
      copies[perspective].delete(id)
      changed(id)
    },
  }
  if (options.query)
    store.query = async (q) => {
      store.pushed.push(q)
      return options.query!(q, store)
    }
  if (capabilities.watch)
    store.watch = (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    }
  if (capabilities.version) store.version = async () => String(version)
  return store
}

export function testAssets(): AssetStore & { calls: string[] } {
  const calls: string[] = []
  return {
    name: 'test-assets',
    capabilities: {},
    calls,
    async put() {},
    async get() {
      return null
    },
    async delete() {},
    async url(key) {
      calls.push(key)
      return `https://assets.test/${key}`
    },
  }
}
