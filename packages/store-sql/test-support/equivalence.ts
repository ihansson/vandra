/**
 * The test both SQL stores run: the same content in the store and in the
 * memory store, the same queries through core's engine over each, and the
 * answers must be identical. The memory store runs no queries itself, so its
 * side is core's own engine, which defines what a query means.
 *
 * The queries are a fixed list plus a few hundred made from a seeded random
 * generator, so a failure names the query and repeats exactly.
 */
import {
  createQueryEngine,
  type DocumentStore,
  defineSchema,
  defineType,
  f,
  type Query,
  type ReadRule,
  type StoredDocument,
  Unsupported,
  type WhereForm,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

export const schema = defineSchema({
  locales: ['en', 'de', 'fr'],
  defaultLocale: 'en',
  types: [
    defineType({ name: 'person', fields: { name: f.string(), age: f.number() } }),
    defineType({ name: 'org', fields: { name: f.string(), rating: f.string() } }),
    defineType({
      name: 'article',
      localized: true,
      fields: {
        title: f.string(),
        slug: f.string(),
        rating: f.number(),
        featured: f.boolean(),
        publishedAt: f.datetime(),
        day: f.date(),
        status: f.enum(['idea', 'writing', 'done']),
        tags: f.array(f.string()),
        scores: f.array(f.number()),
        author: f.reference('person'),
        owner: f.reference(['person', 'org']),
        coAuthors: f.array(f.reference('person')),
        seo: f.object({ title: f.string(), depth: f.object({ level: f.number() }) }),
        body: f.richText(),
      },
    }),
    defineType({
      name: 'page',
      fields: {
        title: f.string().localized(),
        slug: f.string(),
        rating: f.number().localized(),
        parent: f.reference('page'),
        related: f.reference('article').localized(),
        labels: f.array(f.string()).localized(),
        hero: f.asset(),
        meta: f.object({ label: f.string().localized(), order: f.number() }),
      },
    }),
  ],
})

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

function random(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (below: number) => Math.floor(next() * below)
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!
  const chance = (p: number) => next() < p
  return { next, int, pick, chance }
}

const WORDS = [
  'Alpha',
  'alpha',
  'Beta',
  'Zebra crossing',
  'Ärger',
  'éclair',
  '100% _done_',
  "it's",
  'say "hi"',
  '日本語',
  '🌍 world',
  '',
  'a\\b',
  'Zulu',
] as const
const NUMBERS = [0, 1, 2, 3, 3.5, -4, 10, 100, 0.1, 1e21] as const
const TIMES = [
  '2026-01-01T00:00:00.000Z',
  '2026-01-10T09:00:00.000Z',
  '2026-03-05T12:30:00.000Z',
  '2027-06-01T00:00:00.000Z',
] as const
const DAYS = ['2026-01-01', '2026-02-14', '2026-12-31'] as const
const STATUSES = ['idea', 'writing', 'done'] as const
const TAGS = ['news', 'intro', 'deep', 'a b', '🌍'] as const
const LOCALES = ['en', 'de', 'fr'] as const
const PEOPLE = ['p0', 'p1', 'p2', 'p3', 'p4'] as const
const ORGS = ['o0', 'o1'] as const

function makeContent() {
  const r = random(20261214)
  const published: StoredDocument[] = []
  const drafts: StoredDocument[] = []
  const base = (id: string, type: string): StoredDocument => ({
    _id: id,
    _type: type,
    _rev: '',
    _createdAt: r.pick(TIMES),
    _updatedAt: r.pick(TIMES),
    _updatedBy: r.pick(['github:1', 'github:2', 'token:a']),
  })
  const maybe = <T>(p: number, value: () => T): T | undefined => (r.chance(p) ? value() : undefined)
  const set = (doc: StoredDocument, fields: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) (doc as any)[key] = value
    return doc
  }
  const perLocale = <T>(value: () => T) => {
    const out: Record<string, T> = {}
    for (const code of LOCALES) if (r.chance(0.6)) out[code] = value()
    return out
  }

  for (const [at, id] of PEOPLE.entries())
    published.push(set(base(id, 'person'), { name: r.pick(WORDS), age: 20 + at }))
  for (const id of ORGS)
    published.push(set(base(id, 'org'), { name: r.pick(WORDS), rating: r.pick(['low', 'high', 'AAA']) }))

  const article = (id: string, group: string, locale: string | undefined): StoredDocument =>
    set(base(id, 'article'), {
      _locale: locale,
      _translationKey: group,
      title: maybe(0.9, () => r.pick(WORDS)),
      slug: `${id}-slug`,
      // Now and then a value of the wrong type, as an old document can have after a schema change.
      rating: maybe(0.8, () =>
        r.chance(0.08) ? String(r.pick(NUMBERS)) : r.chance(0.05) ? null : r.pick(NUMBERS),
      ),
      featured: maybe(0.7, () => (r.chance(0.05) ? 1 : r.chance(0.5))),
      publishedAt: maybe(0.8, () => r.pick(TIMES)),
      day: maybe(0.6, () => r.pick(DAYS)),
      status: maybe(0.8, () => r.pick(STATUSES)),
      tags: maybe(0.7, () => (r.chance(0.1) ? [] : [r.pick(TAGS), r.pick(TAGS)])),
      scores: maybe(0.5, () => [r.pick(NUMBERS), r.pick(NUMBERS)]),
      author: maybe(0.8, () => ({ _ref: r.pick(PEOPLE) })),
      owner: maybe(0.5, () => ({ _ref: r.chance(0.5) ? r.pick(PEOPLE) : r.pick(ORGS) })),
      coAuthors: maybe(0.5, () => [
        { _key: 'a', _ref: r.pick(PEOPLE) },
        { _key: 'b', _ref: r.pick(PEOPLE) },
      ]),
      seo: maybe(0.6, () =>
        set({} as StoredDocument, {
          title: maybe(0.7, () => r.pick(WORDS)),
          depth: maybe(0.5, () => ({ level: r.pick(NUMBERS) })),
        }),
      ),
      body: maybe(0.3, () => [
        {
          _type: 'block',
          _key: 'k',
          children: [{ _type: 'span', _key: 's', text: `About ${r.pick(WORDS)}` }],
        },
      ]),
    })
  const page = (id: string): StoredDocument =>
    set(base(id, 'page'), {
      title: maybe(0.9, () => perLocale(() => r.pick(WORDS))),
      slug: `${id}-slug`,
      rating: maybe(0.7, () => perLocale(() => r.pick(NUMBERS))),
      parent: maybe(0.4, () => ({ _ref: `g${r.int(20)}` })),
      related: maybe(0.5, () => perLocale(() => ({ _ref: `a${r.int(30)}-en` }))),
      labels: maybe(0.5, () => perLocale(() => [r.pick(TAGS), r.pick(TAGS)])),
      hero: maybe(0.3, () => ({ _ref: 'img1', alt: 'Hero' })),
      meta: maybe(0.6, () =>
        set({} as StoredDocument, {
          label: maybe(0.7, () => perLocale(() => r.pick(WORDS))),
          order: maybe(0.7, () => r.pick(NUMBERS)),
        }),
      ),
    })

  // Each copy is placed as published, as a draft, or as both with different content.
  const place = (make: () => StoredDocument) => {
    const where = r.next()
    if (where < 0.55) published.push(make())
    else if (where < 0.75) drafts.push(make())
    else {
      published.push(make())
      drafts.push(make())
    }
  }
  for (let at = 0; at < 30; at++) {
    const group = `a${at}`
    const codes = LOCALES.filter(() => r.chance(0.55))
    // A few default-locale documents carry no `_locale`, which counts as the default.
    for (const code of codes.length > 0 ? codes : ['de'])
      place(() => article(`${group}-${code}`, group, code === 'en' && r.chance(0.2) ? undefined : code))
  }
  for (let at = 0; at < 30; at++) place(() => page(`g${at}`))
  return { published, drafts }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

type Kind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'date'
  | 'enum'
  | 'strings'
  | 'numbers'
  | 'refs'
  | 'ref'
  | 'other'
  | 'id'
type Shape = { [field: string]: Kind | Shape }

const ARTICLE: Shape = {
  title: 'string',
  slug: 'string',
  rating: 'number',
  featured: 'boolean',
  publishedAt: 'datetime',
  day: 'date',
  status: 'enum',
  tags: 'strings',
  scores: 'numbers',
  author: 'ref',
  owner: 'ref',
  coAuthors: 'refs',
  seo: { title: 'string', depth: { level: 'number' } },
  body: 'other',
  _id: 'id',
  _createdAt: 'datetime',
  _updatedBy: 'id',
  _locale: 'id',
  _translationKey: 'id',
}
const PAGE: Shape = {
  title: 'string',
  slug: 'string',
  rating: 'number',
  parent: 'ref',
  related: 'ref',
  labels: 'strings',
  hero: 'other',
  meta: { label: 'string', order: 'number' },
  _id: 'id',
  _updatedAt: 'datetime',
}

/** What a filter through each reference field can name on its target. */
const TARGETS: Record<string, Shape> = {
  author: { name: 'string', age: 'number', _createdAt: 'datetime' },
  owner: { name: 'string', age: 'number', rating: 'string' },
  parent: { title: 'string', slug: 'string', rating: 'number', parent: 'ref', labels: 'strings' },
  related: { title: 'string', status: 'enum', publishedAt: 'datetime', tags: 'strings', _locale: 'id' },
}

function generator(seed: number) {
  const r = random(seed)
  const value = (kind: Kind): string | number | boolean => {
    switch (kind) {
      case 'number':
      case 'numbers':
        return r.pick(NUMBERS)
      case 'boolean':
        return r.chance(0.5)
      case 'datetime':
        return r.pick(TIMES)
      case 'date':
        return r.pick(DAYS)
      case 'enum':
        return r.pick(STATUSES)
      case 'strings':
        return r.pick(TAGS)
      case 'ref':
      case 'refs':
        return r.pick([...PEOPLE, ...ORGS, 'a3-en', 'g4', 'nobody'])
      default:
        return r.pick([...WORDS, 'a1-en-slug', 'g2-slug', 'github:1', 'en', 'a7'])
    }
  }
  const atom = (kind: Kind): unknown => {
    const exists = () => ({ exists: r.chance(0.5) })
    if (kind === 'other') return exists()
    if (kind === 'strings' || kind === 'numbers' || kind === 'refs')
      return r.chance(0.8) ? { contains: value(kind), ...(r.chance(0.2) ? { exists: true } : {}) } : exists()
    if (kind === 'ref')
      return r.pick([
        () => value(kind),
        () => ({ _id: value(kind) }),
        () => ({ _id: { in: [value(kind), value(kind)] } }),
        () => ({ _id: { ne: value(kind) } }),
        () => ({ _id: exists() }),
      ])()
    const forms: Array<() => unknown> = [
      () => value(kind),
      () => ({ eq: value(kind) }),
      () => ({ ne: value(kind) }),
      () => ({ in: [value(kind), value(kind)] }),
      () => ({ nin: [value(kind)] }),
      exists,
    ]
    if (kind !== 'boolean' && kind !== 'enum' && kind !== 'id')
      forms.push(
        () => ({ [r.pick(['lt', 'lte', 'gt', 'gte'])]: value(kind) }),
        () => ({ gte: value(kind), lt: value(kind) }),
      )
    if (kind === 'string')
      forms.push(
        () => ({ contains: r.pick(['a', 'l', '%', '_', 'ä', '', 'world', '"']) }),
        () => ({ startsWith: r.pick(['A', 'a', 'Z', '', '100%', 'g']) }),
      )
    return r.pick(forms)()
  }
  const fields = (shape: Shape, top: boolean): WhereForm => {
    const out: Record<string, unknown> = {}
    const names = Object.keys(shape).filter((name) => top || !name.startsWith('_'))
    for (let n = r.chance(0.7) ? 1 : 2; n > 0; n--) {
      const name = r.pick(names)
      const kind = shape[name]!
      const target = kind === 'ref' && r.chance(0.5) ? TARGETS[name] : undefined
      if (target) {
        // Through the reference, on the target's own fields and now and then its id.
        const field = r.pick(Object.keys(target))
        out[name] = {
          [field]: atom(target[field] as Kind),
          ...(r.chance(0.2) ? { _id: r.pick([value('ref'), { ne: value('ref') }]) } : {}),
        }
      } else out[name] = typeof kind === 'string' ? atom(kind) : fields(kind, false)
    }
    return out as WhereForm
  }
  const where = (shape: Shape, depth = 0): WhereForm => {
    const roll = r.next()
    if (depth < 2 && roll < 0.12) return { $and: [where(shape, depth + 1), where(shape, depth + 1)] }
    if (depth < 2 && roll < 0.28) return { $or: [where(shape, depth + 1), where(shape, depth + 1)] }
    if (depth < 2 && roll < 0.4) return { $not: where(shape, depth + 1) }
    return fields(shape, true)
  }
  const query = (): Query => {
    const from = r.pick(['article', 'article', 'page', 'page', 'both'] as const)
    const shape =
      from === 'page'
        ? PAGE
        : from === 'article'
          ? ARTICLE
          : ({ title: 'string', slug: 'string', rating: 'number', _id: 'id' } satisfies Shape)
    const q: Query = { from: from === 'both' ? ['article', 'page'] : from }
    if (r.chance(0.85)) q.where = where(shape)
    const sortable = Object.entries(shape)
      .filter(
        ([name, kind]) =>
          typeof kind === 'string' &&
          !['strings', 'numbers', 'refs', 'ref', 'other'].includes(kind) &&
          !['_updatedBy', '_locale', '_translationKey'].includes(name),
      )
      .map(([name]) => name)
    if (r.chance(0.7))
      q.orderBy = [
        {
          field: r.pick(sortable),
          ...(r.chance(0.5) ? { direction: r.pick(['asc', 'desc'] as const) } : {}),
        },
        ...(r.chance(0.3) ? [{ field: r.pick(sortable), direction: 'desc' as const }] : []),
      ]
    if (r.chance(0.5)) q.limit = r.pick([0, 1, 3, 7, 50])
    if (r.chance(0.2)) q.offset = r.pick([0, 2, 10, 500])
    if (r.chance(0.5)) q.count = true
    if (r.chance(0.5)) {
      q.perspective = 'draft'
      if (r.chance(0.3)) q.where = { ...q.where, _status: r.pick(['draft', 'published'] as const) }
    }
    if (r.chance(0.6))
      q.locale = {
        code: r.pick(LOCALES),
        ...(r.chance(0.3)
          ? { fallback: r.pick([false, ['fr'], ['de', 'fr'], []] as const) as string[] | false }
          : {}),
        ...(r.chance(0.4) ? { includeFallback: true } : {}),
      }
    return q
  }
  /** An aggregate query, on its own types, over the same filters. */
  const aggregate = (): Query => {
    const onArticle = r.chance(0.7)
    const keys = onArticle
      ? ['title', 'rating', 'featured', 'status', 'author', 'owner', 'publishedAt', 'day', '_createdAt']
      : ['slug', 'parent', '_updatedAt']
    const dates = new Set(['publishedAt', 'day', '_createdAt', '_updatedAt'])
    const groupBy: Array<string | { field: string; by?: 'year' | 'month' | 'day' }> = []
    for (let n = r.int(3); n > 0; n--) {
      const field = r.pick(keys)
      if (groupBy.some((entry) => (typeof entry === 'string' ? entry : entry.field) === field)) continue
      groupBy.push(
        dates.has(field) && r.chance(0.7) ? { field, by: r.pick(['year', 'month', 'day'] as const) } : field,
      )
    }
    const form: NonNullable<Query['aggregate']> = groupBy.length > 0 ? { groupBy } : {}
    const measures = onArticle ? (['sum', 'avg', 'min', 'max'] as const).filter(() => r.chance(0.4)) : []
    for (const measure of measures) form[measure] = ['rating']
    const q: Query = { from: onArticle ? 'article' : 'page', aggregate: form }
    if (r.chance(0.7)) q.where = where(onArticle ? ARTICLE : PAGE)
    const targets = [
      'count',
      ...groupBy.map((entry) => `group.${typeof entry === 'string' ? entry : entry.field}`),
      ...measures.map((measure) => `${measure}.rating`),
    ]
    if (r.chance(0.6)) q.orderBy = [{ field: r.pick(targets), direction: r.pick(['asc', 'desc'] as const) }]
    if (r.chance(0.4)) q.limit = r.pick([0, 1, 2, 5])
    if (r.chance(0.5)) {
      q.perspective = 'draft'
      if (r.chance(0.3)) q.where = { ...q.where, _status: r.pick(['draft', 'published'] as const) }
    }
    if (r.chance(0.4))
      q.locale = { code: r.pick(LOCALES), ...(r.chance(0.4) ? { includeFallback: true } : {}) }
    return q
  }
  return { query, where, aggregate }
}

const FIXED_AGGREGATES: Query[] = [
  { from: 'article', aggregate: {} },
  { from: 'article', aggregate: { sum: ['rating'], avg: ['rating'], min: ['rating'], max: ['rating'] } },
  { from: 'article', aggregate: { groupBy: [{ field: 'publishedAt', by: 'month' }] } },
  { from: 'article', aggregate: { groupBy: [{ field: 'day', by: 'year' }, 'status'], sum: ['rating'] } },
  {
    from: 'article',
    aggregate: { groupBy: ['author'], avg: ['rating'] },
    orderBy: [{ field: 'avg.rating', direction: 'desc' }],
    limit: 2,
  },
  { from: 'article', aggregate: { groupBy: ['featured', 'title'] }, orderBy: [{ field: 'count' }] },
  { from: 'article', aggregate: { groupBy: ['rating'] }, perspective: 'draft' },
  { from: 'article', aggregate: { groupBy: ['status'] }, locale: { code: 'de', includeFallback: true } },
  {
    from: 'article',
    aggregate: { groupBy: [{ field: '_createdAt', by: 'day' }] },
    where: { _status: 'draft' },
    perspective: 'draft',
  },
  {
    from: 'page',
    aggregate: { groupBy: ['parent'] },
    orderBy: [{ field: 'group.parent', direction: 'desc' }],
  },
  { from: 'person', aggregate: { groupBy: ['name'] } },
]

const FIXED: Query[] = [
  { from: 'article' },
  { from: 'page', orderBy: [{ field: '_id', direction: 'desc' }], limit: 5 },
  { from: 'article', where: { author: 'p1' }, perspective: 'draft' },
  { from: 'article', where: { coAuthors: { contains: 'p2' } } },
  {
    from: 'article',
    where: { tags: { contains: 'news' }, featured: true },
    orderBy: [{ field: 'publishedAt', direction: 'desc' }],
  },
  { from: 'article', where: { seo: { depth: { level: { gte: 1 } } } } },
  { from: 'article', where: { rating: { in: [3, 3.5, 1e21] } }, orderBy: [{ field: 'rating' }] },
  { from: 'article', orderBy: [{ field: 'rating', direction: 'desc' }, { field: 'title' }] },
  { from: 'article', orderBy: [{ field: 'featured' }], limit: 4 },
  { from: 'article', where: { publishedAt: { gte: '2026-01-10T10:00:00+01:00' } } },
  { from: 'article', locale: { code: 'de' }, orderBy: [{ field: 'title' }] },
  { from: 'article', locale: { code: 'de', includeFallback: true }, count: true },
  {
    from: 'article',
    locale: { code: 'fr', fallback: ['de'], includeFallback: true },
    where: { status: 'done' },
    perspective: 'draft',
  },
  { from: 'article', locale: { code: 'de', fallback: false, includeFallback: true } },
  { from: 'page', where: { title: 'Alpha' } },
  { from: 'page', where: { title: { startsWith: 'A' } }, locale: { code: 'de' } },
  { from: 'page', where: { title: { exists: false } }, locale: { code: 'fr', fallback: false } },
  { from: 'page', where: { $not: { title: { ne: 'Beta' } } } },
  { from: 'page', where: { related: 'a3-en' }, locale: { code: 'de' } },
  { from: 'page', where: { labels: { contains: 'news' } } },
  { from: 'page', where: { meta: { label: { contains: 'a' }, order: { lt: 10 } } }, locale: { code: 'en' } },
  { from: 'page', orderBy: [{ field: 'title' }], locale: { code: 'de', fallback: ['fr'] } },
  { from: 'page', orderBy: [{ field: 'rating', direction: 'desc' }] },
  { from: ['article', 'page'], where: { slug: { contains: '1' } }, orderBy: [{ field: 'slug' }], limit: 6 },
  { from: ['article', 'page'], orderBy: [{ field: 'title', direction: 'desc' }], locale: { code: 'en' } },
  { from: ['article', 'page'], where: { parent: 'g3' } },
  {
    from: ['article', 'page'],
    where: { $or: [{ _type: 'page' }, { _id: { in: ['a1-en', 'a1-de', 'a2-fr'] } }] } as WhereForm,
  },
  { from: ['person', 'org'], orderBy: [{ field: 'name' }] },
  { from: 'article', perspective: 'draft', where: { _status: 'draft', rating: { gt: 1 } }, count: true },
  { from: 'article', search: 'alpha' },
  { from: ['article', 'page'], search: 'zebra cross', perspective: 'draft' },
]

/** Read rules to run every query under: none, a whole type hidden, and filters that travel with the query. */
const RULES: Array<[string, ReadRule | undefined]> = [
  ['no read rule', undefined],
  ['a hidden type', (type) => type !== 'page'],
  [
    'read rules that are filters',
    (type) =>
      type === 'article'
        ? { $or: [{ author: 'p1' }, { status: { in: ['done', 'writing'] } }] }
        : type === 'page'
          ? { $not: { parent: 'g3' } }
          : true,
  ],
  [
    'read rules that go through references',
    (type) =>
      type === 'article'
        ? { $or: [{ author: { age: { gte: 22 } } }, { owner: { name: { exists: true } } }] }
        : type === 'page'
          ? { $not: { parent: { slug: { contains: '1' } } } }
          : type === 'person'
            ? { name: { ne: 'Alpha' } }
            : true,
  ],
]

export interface EquivalenceOptions {
  name: string
  /** A new, empty store. */
  create(): Promise<DocumentStore>
  /** How many generated queries to run. Default 300. */
  generated?: number
}

/** The query returning ids only: what is compared is which documents come back, and in what order. */
function selecting(q: Query): Query {
  const select = Array.isArray(q.from)
    ? Object.fromEntries(q.from.map((type) => [type, { _id: true as const }]))
    : { _id: true as const }
  return { ...q, select }
}

function strip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, item) => (key === '_rev' ? undefined : item)))
}

export function runQueryEquivalence(options: EquivalenceOptions): void {
  // A few hundred queries each way. Quick alone, slow when the whole repository is tested at once.
  describe(`query equivalence: ${options.name}`, { timeout: 120_000 }, () => {
    const content = makeContent()
    const memory = memoryStore({ documents: content.published, drafts: content.drafts })
    const reference = createQueryEngine({ schema, store: memory })
    let store: DocumentStore
    let engine: ReturnType<typeof createQueryEngine>
    let unsupported: Query[] = []
    let grouped = 0
    /** How often the whole store was listed, which is what an answer from core's index costs. */
    let listed = 0

    beforeAll(async () => {
      store = await options.create()
      const result = await store.write([
        ...content.published.map((doc) => ({
          op: 'create' as const,
          doc,
          perspective: 'published' as const,
        })),
        ...content.drafts.map((doc) => ({ op: 'create' as const, doc, perspective: 'draft' as const })),
      ])
      expect(result.ok).toBe(true)
      const query = store.query!.bind(store)
      store.query = async (q) => {
        const answer = await query(q)
        if (answer === Unsupported) unsupported.push(q)
        else if (answer.groups) grouped++
        return answer
      }
      const list = store.list.bind(store)
      store.list = (type, opts) => {
        listed++
        return list(type, opts)
      }
      engine = createQueryEngine({ schema, store })
    })
    afterAll(async () => {
      reference.close()
      engine?.close()
      await store?.close?.()
    })

    /** Both engines answer the query, and every page of it, the same. Returns how many rows there were. */
    async function same(q: Query, read: ReadRule | undefined, draftIds?: ReadonlySet<string>): Promise<void> {
      const opts = { ...(read ? { read } : {}), ...(draftIds ? { draftIds } : {}) }
      let page = selecting(q)
      for (let pages = 0; pages < 50; pages++) {
        const [expected, actual] = await Promise.all([
          reference.execute(page, opts),
          engine.execute(page, opts),
        ])
        // Without an order the rows of a page are still in a set order: by id.
        expect(strip(actual), JSON.stringify(page)).toEqual(strip(expected))
        if (!expected.cursor) return
        const { offset: _offset, ...rest } = page
        page = { ...rest, cursor: expected.cursor }
      }
    }

    for (const [label, read] of RULES) {
      it(`answers the fixed queries as core does, with ${label}`, async () => {
        unsupported = []
        for (const q of FIXED) {
          // The two sides search differently: by word in the database, by substring in core.
          if (q.search !== undefined) continue
          await same(q, read)
        }
        // A read rule that is a filter keeps a list with fallback versions in core. Nothing else may be handed back.
        const allowed = (q: Query) =>
          typeof read?.('article', { perspective: 'published' }) === 'object' && q.locale?.includeFallback
        expect(unsupported.filter((q) => !allowed(q))).toEqual([])
      })

      it(`answers generated queries as core does, with ${label}`, async () => {
        unsupported = []
        const make = generator(7 + label.length)
        for (let n = options.generated ?? 300; n > 0; n--) await same(make.query(), read)
        expect(unsupported).toEqual([])
      })
    }

    /** Both engines group the same, page by page. Sums of fractions may differ in the last digits, so figures are rounded. */
    async function sameGroups(
      q: Query,
      read: ReadRule | undefined,
      draftIds?: ReadonlySet<string>,
    ): Promise<void> {
      const opts = { ...(read ? { read } : {}), ...(draftIds ? { draftIds } : {}) }
      const round = (value: unknown): unknown =>
        JSON.parse(
          JSON.stringify(value, (_key, item) =>
            typeof item === 'number' && !Number.isInteger(item) ? Number(item.toPrecision(12)) : item,
          ),
        )
      let page = q
      for (let pages = 0; pages < 50; pages++) {
        const [expected, actual] = await Promise.all([
          reference.execute(page, opts),
          engine.execute(page, opts),
        ])
        expect(round(actual), JSON.stringify(page)).toEqual(round(expected))
        if (!expected.cursor) return
        const { offset: _offset, ...rest } = page
        page = { ...rest, cursor: expected.cursor }
      }
    }

    for (const [label, read] of RULES)
      it(`groups as core does, with ${label}`, async () => {
        unsupported = []
        const make = generator(11 + label.length)
        const queries = [...FIXED_AGGREGATES]
        for (let n = Math.ceil((options.generated ?? 300) / 2); n > 0; n--) queries.push(make.aggregate())
        grouped = 0
        for (const q of queries) await sameGroups(q, read)
        // The store grouped them itself, rather than handing core the documents.
        expect(grouped).toBeGreaterThan(queries.length / 2)
        // Only a list with fallback versions under a read rule that is a filter is core's to answer.
        const allowed = (q: Query) =>
          typeof read?.('article', { perspective: 'published' }) === 'object' && q.locale?.includeFallback
        expect(unsupported.filter((q) => !allowed(q))).toEqual([])
        expect(unsupported.every((q) => q.aggregate === undefined || allowed(q))).toBe(true)
      })

    it('answers a filter through a reference without listing the store, after a write too', async () => {
      unsupported = []
      engine.invalidate()
      listed = 0
      const q: Query = {
        from: 'article',
        where: { author: { age: { gte: 22 } } },
        orderBy: [{ field: 'slug' }],
        count: true,
      }
      await same(q, undefined)
      await same({ ...q, perspective: 'draft', limit: 3 }, undefined)
      const [person] = await store.get(['p0'], { perspective: 'published' })
      await store.write([{ op: 'replace', doc: person!, perspective: 'published' }])
      await same(q, undefined)
      expect(unsupported).toEqual([])
      expect(listed).toBe(0)
    })

    it('lets core answer when a filter through a reference matches too many documents', async () => {
      const many = Array.from({ length: 1001 }, (_, n) => ({
        op: 'create' as const,
        perspective: 'published' as const,
        doc: { ...content.published.find((doc) => doc._type === 'org')!, _id: `many-${n}`, rating: 'many' },
      }))
      const drop = many.map(({ doc }) => ({
        op: 'delete' as const,
        id: doc._id,
        perspective: 'published' as const,
      }))
      await Promise.all([store.write(many), memory.write(many)])
      engine.invalidate()
      listed = 0
      await same({ from: 'article', where: { $not: { owner: { rating: 'many' } } } }, undefined)
      expect(listed).toBeGreaterThan(0)
      await Promise.all([store.write(drop), memory.write(drop)])
      engine.invalidate()
      listed = 0
      await same({ from: 'article', where: { $not: { owner: { rating: 'many' } } } }, undefined)
      expect(listed).toBe(0)
    })

    it('hands back a query with more values than a statement takes', async () => {
      unsupported = []
      const ids = Array.from({ length: 40_000 }, (_, n) => `a${n}-en`)
      await same({ from: 'article', where: { _id: { in: ids } } }, undefined)
      expect(unsupported).toHaveLength(1)
    })

    it('joins documents as core does when a few named drafts are shown', async () => {
      const shown = new Set(content.drafts.slice(0, 6).map((doc) => doc._id))
      const queries: Query[] = [
        {
          from: 'article',
          perspective: 'draft',
          locale: { code: 'de' },
          select: { title: true, author: { name: true }, owner: true },
        } as Query,
        {
          from: 'person',
          perspective: 'draft',
          select: {
            name: true,
            articles: {
              $referencedBy: { type: 'article', field: 'author', select: { title: true, slug: true } },
            },
          },
        } as Query,
        {
          from: 'page',
          perspective: 'draft',
          select: { parent: { slug: true, parent: { slug: true } } },
        } as Query,
      ]
      for (const [, read] of RULES)
        for (const q of queries) {
          const opts = { ...(read ? { read } : {}), draftIds: shown }
          engine.invalidate()
          listed = 0
          const outcome = (run: Promise<unknown>) =>
            run.then(strip, (error: Error) => ({ error: error.message }))
          const [expected, actual] = await Promise.all([
            outcome(reference.execute(q, opts)),
            outcome(engine.execute(q, opts)),
          ])
          expect(expected, JSON.stringify(q)).toHaveProperty('items')
          expect(actual, JSON.stringify(q)).toEqual(expected)
          expect(listed).toBe(0)
        }
    })

    // What a preview link reads: the drafts it was made for, and every other document as published.
    for (const [label, read] of RULES)
      it(`shows a few named drafts as core does, with ${label}`, async () => {
        unsupported = []
        listed = 0
        let expectedLists = false
        const make = generator(23 + label.length)
        const drafts = [...content.drafts.map((doc) => doc._id), 'nothing-here']
        for (let n = options.generated ?? 300; n > 0; n--) {
          const aggregate = n % 5 === 0
          const q: Query = { ...(aggregate ? make.aggregate() : make.query()), perspective: 'draft' }
          const shown = new Set([drafts[n % drafts.length]!, drafts[(n * 7) % drafts.length]!])
          // Core keeps a list with fallback versions, and one filtered by status.
          const kept = q.locale?.includeFallback || Object.hasOwn(q.where ?? {}, '_status')
          // An index kept from an earlier query would hide that this one needed it.
          engine.invalidate()
          const before = listed
          if (aggregate) await sameGroups(q, read, shown)
          else await same(q, read, shown)
          if (!kept) expect(listed, JSON.stringify(q)).toBe(before)
          else expectedLists ||= listed > before
        }
        expect(unsupported).toEqual([])
        expect(expectedLists).toBe(true)
      })

    it('searches by word, as a prefix, within the perspective and the types asked for', async () => {
      const find = async (q: Query) =>
        ((await engine.execute(selecting(q))).items as Array<{ _id: string }>).map((row) => row._id).sort()
      const holds = (docs: StoredDocument[], word: string, type?: string) =>
        docs
          .filter(
            (doc) =>
              (type === undefined || doc._type === type) &&
              JSON.stringify(strip({ ...doc, _id: '', slug: '' }))
                .toLowerCase()
                .match(new RegExp(`(^|[^\\p{L}\\p{N}])${word}`, 'u')),
          )
          .map((doc) => doc._id)
          .sort()
      unsupported = []
      expect(await find({ from: 'article', search: 'zebra' })).toEqual(
        holds(content.published, 'zebra', 'article'),
      )
      expect(await find({ from: 'article', search: 'zeb' })).toEqual(
        holds(content.published, 'zebra', 'article'),
      )
      expect(await find({ from: 'page', search: 'cross zebra' })).toEqual(
        holds(content.published, 'zebra', 'page'),
      )
      expect(await find({ from: 'article', search: 'nothinglikethis' })).toEqual([])
      const overlay = [
        ...content.drafts,
        ...content.published.filter((doc) => !content.drafts.some((draft) => draft._id === doc._id)),
      ]
      expect(await find({ from: 'article', search: 'zebra', perspective: 'draft' })).toEqual(
        holds(overlay, 'zebra', 'article'),
      )
      expect(unsupported).toEqual([])
      const hits = await store.search!('zebra', { types: ['article'], limit: 2 })
      expect(hits.hits).toHaveLength(Math.min(2, holds(content.published, 'zebra', 'article').length))
    })
  })
}
