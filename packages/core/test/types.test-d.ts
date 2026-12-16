/**
 * Type-level tests. This file is checked by `tsc` (the `typecheck` script)
 * and never run. Every example query in the spec is here, and so is a
 * deliberately wrong variant of each rule, marked with `@ts-expect-error`.
 */
import { expectTypeOf } from 'vitest'
import {
  type AssetRef,
  type createQueryApi,
  type Doc,
  f,
  type PortableTextBlock,
  type Ref,
  type ResolvedAsset,
  referencedBy,
  type SingletonName,
  type TypeName,
} from '../src/index.js'
import type { Schema } from './fixtures/schema.js'

declare const vandra: ReturnType<typeof createQueryApi<Schema>>

type Asset = ResolvedAsset<Schema>

// --- Doc -------------------------------------------------------------------

expectTypeOf<TypeName<Schema>>().toEqualTypeOf<
  'person' | 'organisation' | 'post' | 'page' | 'settings' | 'homepage' | 'seo.redirect' | 'vandra.asset'
>()
expectTypeOf<SingletonName<Schema>>().toEqualTypeOf<'settings' | 'homepage'>()

type Post = Doc<Schema, 'post'>
expectTypeOf<Post['_type']>().toEqualTypeOf<'post'>()
expectTypeOf<Post['_locale']>().toEqualTypeOf<'en' | 'de' | 'fr'>()
expectTypeOf<Post['_translationKey']>().toEqualTypeOf<string>()
expectTypeOf<Post['title']>().toEqualTypeOf<string>()
expectTypeOf<Post['publishedAt']>().toEqualTypeOf<string | undefined>()
expectTypeOf<Post['status']>().toEqualTypeOf<'idea' | 'writing' | 'done' | undefined>()
expectTypeOf<Post['author']>().toEqualTypeOf<Ref<'person'>>()
expectTypeOf<Post['owner']>().toEqualTypeOf<Ref<'person' | 'organisation'> | undefined>()
expectTypeOf<Post['tags']>().toEqualTypeOf<string[] | undefined>()
expectTypeOf<Post['seo']>().toEqualTypeOf<{ title?: string; description?: string } | undefined>()
expectTypeOf<NonNullable<Post['blocks']>[number]>().toEqualTypeOf<
  | { _key: string; _type: 'hero'; heading: string; image?: AssetRef }
  | { _key: string; _type: 'quote'; text: string; by?: string }
>()
type BodyBlock = NonNullable<Post['body']>[number]
expectTypeOf<Extract<BodyBlock, { _type: 'callToAction' }>>().toEqualTypeOf<{
  _key: string
  _type: 'callToAction'
  label: string
  page: Ref<'page'>
}>()
expectTypeOf<Extract<BodyBlock, { _type: 'block' }>>().toExtend<PortableTextBlock<any>>()

// Documents of a type that is not localised have no locale fields.
expectTypeOf<Doc<Schema, 'person'>>().not.toHaveProperty('_locale')

// Field-level localisation is a map with every locale optional.
type Page = Doc<Schema, 'page'>
expectTypeOf<Page['title']>().toEqualTypeOf<{ en?: string; de?: string; fr?: string }>()
expectTypeOf<Page['subtitle']>().toEqualTypeOf<{ en?: string; de?: string; fr?: string } | undefined>()
expectTypeOf<Page['cover']>().toEqualTypeOf<
  | { _ref: string; alt?: string; crop?: AssetRef['crop']; hotspot?: AssetRef['hotspot']; caption?: string }
  | undefined
>()

// Mutually referencing types infer.
expectTypeOf<Doc<Schema, 'person'>['employer']>().toEqualTypeOf<Ref<'organisation'> | undefined>()
expectTypeOf<Doc<Schema, 'organisation'>['founder']>().toEqualTypeOf<Ref<'person'> | undefined>()

// Assets carry the schema's extra fields, and plugin types are documents too.
expectTypeOf<Doc<Schema, 'vandra.asset'>['credit']>().toEqualTypeOf<string | undefined>()
expectTypeOf<Doc<Schema, 'vandra.asset'>['mimeType']>().toEqualTypeOf<string>()
expectTypeOf<Doc<Schema, 'seo.redirect'>['from']>().toEqualTypeOf<string>()

// @ts-expect-error not a type in the schema
type _Missing = Doc<Schema, 'nope'>

// --- The first example in section 05 ----------------------------------------

async function example() {
  const posts = await vandra
    .from('post')
    .locale('en')
    .where({ publishedAt: { lte: new Date() } })
    .select({
      title: true,
      slug: true,
      author: { name: true, photo: true },
    })
    .orderBy('publishedAt', 'desc')
    .limit(10)

  expectTypeOf(posts).toEqualTypeOf<
    Array<{ title: string; slug: string; author: { name: string; photo?: Asset } }>
  >()
}

// --- No select -------------------------------------------------------------

async function wholeDocuments() {
  const posts = await vandra.from('post')
  // References stay as `{ _ref }` and asset fields are resolved.
  expectTypeOf(posts[0]!.author).toEqualTypeOf<Ref<'person'>>()
  const people = await vandra.from('person')
  expectTypeOf(people[0]!.photo).toEqualTypeOf<Asset | undefined>()
  expectTypeOf<Asset['url']>().toEqualTypeOf<string>()
  expectTypeOf<Asset['credit']>().toEqualTypeOf<string | undefined>()

  // `.raw()` leaves asset fields as stored.
  const raw = await vandra.from('person').raw()
  expectTypeOf(raw[0]!.photo).toEqualTypeOf<AssetRef | undefined>()

  // Per-use asset fields come back with the resolved asset.
  const pages = await vandra.from('page')
  expectTypeOf(pages[0]!.cover!.caption).toEqualTypeOf<string | undefined>()
  expectTypeOf(pages[0]!.cover!.url).toEqualTypeOf<string>()
}

// --- Wildcards and unions ---------------------------------------------------

async function landingPage() {
  const page = await vandra
    .from('page')
    .where({ slug: 'pricing' })
    .select({
      '*': true,
      blocks: {
        '*': true,
        teamList: { '*': true, members: { name: true, photo: true } },
      },
    })
    .first()

  expectTypeOf(page!._id).toEqualTypeOf<string>()
  expectTypeOf(page!.slug).toEqualTypeOf<string>()
  type Block = NonNullable<NonNullable<typeof page>['blocks']>[number]
  expectTypeOf<Block>().toEqualTypeOf<
    | { _key: string; _type: 'hero'; heading: string; image?: Asset }
    | { _key: string; _type: 'quote'; text: string; by?: string }
    | { _key: string; _type: 'teamList'; title?: string; members: Array<{ name: string; photo?: Asset }> }
  >()

  // Tags that are neither listed nor covered by a wildcard are left out.
  const heroes = await vandra.from('page').select({ blocks: { hero: { heading: true } } })
  expectTypeOf<NonNullable<(typeof heroes)[number]['blocks']>[number]>().toEqualTypeOf<{
    _key: string
    _type: 'hero'
    heading: string
  }>()
}

// --- Item keys ---------------------------------------------------------------

async function itemKeys() {
  // `_key` and `_type` come back anyway, so naming them is allowed.
  const pages = await vandra
    .from('page')
    .select({ blocks: { hero: { _key: true, _type: true, heading: true } } })
  expectTypeOf<NonNullable<(typeof pages)[number]['blocks']>[number]>().toEqualTypeOf<{
    _key: string
    _type: 'hero'
    heading: string
  }>()
  // @ts-expect-error `_key` takes true
  vandra.from('page').select({ blocks: { hero: { _key: { x: true } } } })
}

// --- References to several types --------------------------------------------

async function severalTypes() {
  const posts = await vandra
    .from('post')
    .select({ owner: { person: { name: true }, organisation: { legalName: true } } })
  expectTypeOf(posts[0]!.owner).toEqualTypeOf<
    { _type: 'person'; name: string } | { _type: 'organisation'; legalName: string } | undefined
  >()

  // A weak reference can resolve to null.
  const people = await vandra.from('person').select({ favouritePost: { title: true } })
  expectTypeOf(people[0]!.favouritePost).toEqualTypeOf<{ title: string } | null | undefined>()

  // Several types at once: a union on `_type`.
  const mixed = await vandra.from(['post', 'page'])
  expectTypeOf(mixed[0]!._type).toEqualTypeOf<'post' | 'page'>()
  const picked = await vandra.from(['post', 'page']).select({ post: { title: true }, page: { slug: true } })
  expectTypeOf(picked[0]!).toEqualTypeOf<{ _type: 'post'; title: string } | { _type: 'page'; slug: string }>()
}

// --- Reverse references -----------------------------------------------------

async function reverse() {
  const authors = await vandra.from('person').select({
    name: true,
    latestPosts: referencedBy('post', 'author', {
      select: { title: true, slug: true },
      orderBy: ['publishedAt', 'desc'],
      limit: 3,
    }),
    postCount: referencedBy('post', 'author', { count: true }),
  })
  expectTypeOf(authors).toEqualTypeOf<
    Array<{ name: string; latestPosts: Array<{ title: string; slug: string }>; postCount: number }>
  >()

  // Arrays of references count as reference fields.
  await vandra.from('person').select({ coAuthored: referencedBy('post', 'coAuthors', { count: true }) })

  vandra.from('person').select({
    // @ts-expect-error `title` is not a reference field
    bad: referencedBy('post', 'title'),
  })
  vandra.from('organisation').select({
    // @ts-expect-error `author` points at person, not organisation
    bad: referencedBy('post', 'author'),
  })
  vandra.from('person').select({
    // @ts-expect-error not a type in the schema
    bad: referencedBy('article', 'author'),
  })
  vandra.from('person').select({
    // @ts-expect-error the nested selection names a field post does not have
    bad: referencedBy('post', 'author', { select: { headline: true } }),
  })
}

// --- Inside rich text -------------------------------------------------------

async function richText() {
  const posts = await vandra.from('post').select({
    title: true,
    body: {
      '*': true,
      callToAction: { '*': true, page: { slug: true } },
      internalLink: { '*': true, target: { post: { slug: true }, page: { slug: true, _type: true } } },
    },
  })
  type Block = NonNullable<(typeof posts)[number]['body']>[number]
  expectTypeOf<Extract<Block, { _type: 'callToAction' }>>().toEqualTypeOf<{
    _key: string
    _type: 'callToAction'
    label: string
    page: { slug: string }
  }>()
  type MarkDef = NonNullable<Extract<Block, { _type: 'block' }>['markDefs']>[number]
  expectTypeOf<MarkDef>().toEqualTypeOf<
    | { _key: string; _type: 'link'; href: string }
    | {
        _key: string
        _type: 'internalLink'
        target: { _type: 'post'; slug: string } | { _type: 'page'; slug: string }
      }
  >()
}

// --- The default link annotation (review 9.3) -----------------------------

{
  type Marks<F> = F extends { '~t': { annotations: infer A } } ? keyof A : never
  const plain = f.richText()
  expectTypeOf<Marks<typeof plain>>().toEqualTypeOf<'link'>()
  const styled = f.richText({ styles: ['normal'] })
  expectTypeOf<Marks<typeof styled>>().toEqualTypeOf<'link'>()
  const none = f.richText({ annotations: {} })
  expectTypeOf<Marks<typeof none>>().toBeNever()
}

// --- Locale -----------------------------------------------------------------

async function locale() {
  // Without a locale a localised field is its whole map.
  const all = await vandra.from('page').select({ title: true, subtitle: true })
  expectTypeOf(all[0]!.title).toEqualTypeOf<{ en?: string; de?: string; fr?: string }>()

  // With the default fallback, a required localised field is always present.
  const de = await vandra
    .from('page')
    .locale('de')
    .select({ title: true, subtitle: true, featuredPost: { title: true } })
  expectTypeOf(de[0]!).toEqualTypeOf<{ title: string; subtitle?: string; featuredPost: { title: string } }>()

  const viaFr = await vandra
    .from('page')
    .locale('de', { fallback: ['fr'] })
    .select({ title: true })
  expectTypeOf(viaFr[0]!).toEqualTypeOf<{ title: string }>()

  // `fallback: false` widens: German or nothing.
  const strict = await vandra
    .from('page')
    .locale('de', { fallback: false })
    .select({ title: true, slug: true, featuredPost: { title: true }, parent: { slug: true } })
  expectTypeOf(strict[0]!).toEqualTypeOf<{
    title?: string
    slug: string
    featuredPost: { title: string } | null
    parent?: { slug: string }
  }>()

  // Whole documents follow the same rules.
  const whole = await vandra.from('settings').locale('de')
  expectTypeOf(whole[0]!.tagline).toEqualTypeOf<string | undefined>()

  // @ts-expect-error not a locale of the schema
  vandra.from('page').locale('es')
  // @ts-expect-error fallback locales must be locales of the schema
  vandra.from('page').locale('de', { fallback: ['es'] })
}

// --- Perspective, partial, single results -----------------------------------

async function shapes(isPreview: boolean) {
  const q = vandra.from('post').select({ title: true, author: { name: true } })

  // The perspective does not change the result type.
  const rows = await q.perspective(isPreview ? 'draft' : 'published')
  expectTypeOf(rows).toEqualTypeOf<Array<{ title: string; author: { name: string } }>>()

  // `.partial()` makes user fields optional at every depth and keeps the keys unions narrow on.
  const partial = await q.partial()
  expectTypeOf(partial).toEqualTypeOf<Array<{ title?: string; author?: { name?: string } }>>()
  const blocks = await vandra.from('post').select({ blocks: true }).partial()
  type PartialBlock = NonNullable<(typeof blocks)[number]['blocks']>[number]
  expectTypeOf<Extract<PartialBlock, { _type: 'quote' }>>().toEqualTypeOf<{
    _key: string
    _type: 'quote'
    text?: string
    by?: string
  }>()
  expectTypeOf<Extract<PartialBlock, { _type: 'hero' }>['heading']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<NonNullable<Extract<PartialBlock, { _type: 'hero' }>['image']>['url']>().toEqualTypeOf<
    string | undefined
  >()

  expectTypeOf(await q.first()).toEqualTypeOf<{ title: string; author: { name: string } } | null>()
  expectTypeOf(await q.byId('hello-world')).toEqualTypeOf<{
    title: string
    author: { name: string }
  } | null>()
  expectTypeOf(await q.count()).toEqualTypeOf<number>()
  const paged = await q.page({ count: true })
  expectTypeOf(paged.items).toEqualTypeOf<Array<{ title: string; author: { name: string } }>>()
  expectTypeOf(paged.cursor).toEqualTypeOf<string | undefined>()
}

// --- Filters ----------------------------------------------------------------

function filters() {
  const q = vandra.from('post')
  q.where({ title: 'Hello', rating: { gte: 3 }, featured: true, status: { in: ['idea', 'done'] } })
  q.where({ title: { contains: 'Hel' }, tags: { contains: 'news' }, coAuthors: { contains: 'ada-lovelace' } })
  q.where({ author: { name: 'Ada' } }) // through a reference
  q.where({ author: 'ada-lovelace' }) // by id
  q.where({ $or: [{ featured: true }, { $not: { status: 'idea' } }], _updatedAt: { gt: '2026-01-01' } })
  q.where({ seo: { title: { exists: true } }, body: { exists: false } })

  // @ts-expect-error not a field of post
  q.where({ headline: 'Hello' })
  // @ts-expect-error `contains` does not fit a number
  q.where({ rating: { contains: 'x' } })
  // @ts-expect-error `lte` does not fit a boolean
  q.where({ featured: { lte: true } })
  // @ts-expect-error not a value of the enum
  q.where({ status: 'published' })
  // @ts-expect-error a number is not a string
  q.where({ title: 5 })
  // @ts-expect-error filters through a reference go one level deep
  q.where({ author: { employer: { legalName: 'Analytical Engines' } } })
  // @ts-expect-error not a field of the referenced type
  q.where({ author: { legalName: 'x' } })

  q.orderBy('publishedAt', 'desc').orderBy('_createdAt')
  // @ts-expect-error not a field
  q.orderBy('nope')
  // @ts-expect-error rich text is not sortable
  q.orderBy('body')
  // @ts-expect-error a reference is not sortable
  q.orderBy('author')
}

// --- Wrong selections -------------------------------------------------------

function wrongSelections() {
  // @ts-expect-error not a type in the schema
  vandra.from('article')
  // @ts-expect-error not a type in the schema
  vandra.from(['post', 'article'])

  // @ts-expect-error not a field of post
  vandra.from('post').select({ headline: true })
  // @ts-expect-error not a field of the referenced type
  vandra.from('post').select({ author: { legalName: true } })
  // @ts-expect-error a scalar cannot be selected into
  vandra.from('post').select({ title: { length: true } })
  // @ts-expect-error not a tag of the union
  vandra.from('post').select({ blocks: { banner: true } })
  // @ts-expect-error not a field of that union member
  vandra.from('post').select({ blocks: { hero: { text: true } } })
  // @ts-expect-error a reference to several types is selected by type name
  vandra.from('post').select({ owner: { name: true } })
  // @ts-expect-error not a block or annotation of this rich text field
  vandra.from('post').select({ body: { video: true } })
}

void [
  example,
  wholeDocuments,
  landingPage,
  itemKeys,
  severalTypes,
  reverse,
  richText,
  locale,
  shapes,
  filters,
  wrongSelections,
]

// --- Aggregates ------------------------------------------------------------

{
  const perMonth = await vandra
    .from('post')
    .aggregate({
      groupBy: [{ field: 'publishedAt', by: 'month' }, 'status', 'author', 'slug', '_createdAt'],
      sum: ['rating'],
      avg: ['rating'],
    })
    .orderBy('sum.rating', 'desc')
    .orderBy('group.publishedAt')
    .orderBy('count')
  expectTypeOf(perMonth).toEqualTypeOf<
    Array<{
      group: {
        publishedAt: string | null
        status: 'idea' | 'writing' | 'done' | null
        author: string
        slug: string
        _createdAt: string
      }
      count: number
      sum: { rating: number }
      avg: { rating: number | null }
    }>
  >()

  const total = await vandra.from('post').aggregate({ min: ['rating'], max: ['rating'] })
  expectTypeOf(total).toEqualTypeOf<
    Array<{ group: {}; count: number; min: { rating: number | null }; max: { rating: number | null } }>
  >()
  expectTypeOf(await vandra.from('person').aggregate({}).page()).toEqualTypeOf<{
    items: Array<{ group: {}; count: number }>
    cursor?: string
  }>()

  // @ts-expect-error: a list cannot be grouped by
  vandra.from('post').aggregate({ groupBy: ['tags'] })
  // @ts-expect-error: a localised field cannot be grouped by
  vandra.from('page').aggregate({ groupBy: ['title'] })
  // @ts-expect-error: only dates have parts
  vandra.from('post').aggregate({ groupBy: [{ field: 'status', by: 'month' }] })
  // @ts-expect-error: no such part
  vandra.from('post').aggregate({ groupBy: [{ field: 'publishedAt', by: 'week' }] })
  // @ts-expect-error: sums take numbers
  vandra.from('post').aggregate({ sum: ['title'] })
  const byStatus = vandra.from('post').aggregate({ groupBy: ['status'] })
  // @ts-expect-error: the order names something the aggregate does not return
  byStatus.orderBy('sum.rating')
  // @ts-expect-error: one type only
  vandra.from(['post', 'page']).aggregate({})
}
