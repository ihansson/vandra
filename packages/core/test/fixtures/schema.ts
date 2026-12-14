/**
 * The reference schema used by the tests. It follows the examples in the
 * spec (sections 04 and 05) and adds the cases that stress inference:
 * mutual references, references to several types, weak references, both
 * kinds of localisation, a localised singleton, rich text with custom blocks
 * and annotations, per-use asset fields and a schema plugin.
 */
import { defineFieldType, defineSchema, defineSchemaPlugin, defineType, f } from '../../src/index.js'

export const seoGroup = () =>
  defineFieldType('seo.group', f.object({ title: f.string().max(60), description: f.string().max(160) }))

export const seoPlugin = defineSchemaPlugin({
  name: 'seo',
  prefix: 'seo',
  types: [
    defineType({
      name: 'seo.redirect',
      fields: { from: f.string().required().unique(), to: f.string().required() },
    }),
  ],
})

export const person = defineType({
  name: 'person',
  description: 'Someone who writes for the site.',
  fields: {
    name: f.string().required(),
    photo: f.asset({ accept: 'image/*' }),
    employer: f.reference('organisation'),
    favouritePost: f.reference('post').weak(),
  },
})

export const organisation = defineType({
  name: 'organisation',
  fields: {
    legalName: f.string().required(),
    founder: f.reference('person'),
  },
})

const link = f.object({ href: f.string().required() })
const internalLink = f.object({ target: f.reference(['post', 'page']).required() })
const callToAction = f.object({ label: f.string().required(), page: f.reference('page').required() })

export const post = defineType({
  name: 'post',
  description: 'A blog article.',
  localized: true,
  fields: {
    title: f.string().required().max(120),
    slug: f.string().required().unique(),
    publishedAt: f.datetime().default(() => new Date()),
    status: f.enum(['idea', 'writing', 'done']),
    rating: f.number(),
    featured: f.boolean(),
    tags: f.array(f.string()),
    author: f.reference('person').required(),
    owner: f.reference(['person', 'organisation']),
    coAuthors: f.array(f.reference('person')),
    body: f.richText({
      styles: ['normal', 'h2', 'h3'],
      decorators: ['strong', 'em'],
      annotations: { link, internalLink },
      blocks: { callToAction },
    }),
    seo: seoGroup(),
    blocks: f.array(
      f.union({
        hero: f.object({ heading: f.string().required(), image: f.asset() }),
        quote: f.object({ text: f.string().required(), by: f.string() }),
      }),
    ),
  },
})

export const page = defineType({
  name: 'page',
  fields: {
    title: f.string().required().localized(),
    subtitle: f.string().localized(),
    slug: f.string().required().unique(),
    parent: f.reference('page'),
    featuredPost: f.reference('post').required(),
    cover: f.asset({ fields: { caption: f.string() } }),
    blocks: f.array(
      f.union({
        hero: f.object({ heading: f.string().required(), image: f.asset() }),
        quote: f.object({ text: f.string().required(), by: f.string() }),
        teamList: f.object({ title: f.string(), members: f.array(f.reference('person')).required() }),
      }),
    ),
  },
})

export const settings = defineType({
  name: 'settings',
  singleton: true,
  fields: {
    siteName: f.string().required(),
    tagline: f.string().localized(),
  },
})

export const homepage = defineType({
  name: 'homepage',
  singleton: true,
  localized: true,
  fields: { heading: f.string().required() },
})

export const schema = defineSchema({
  locales: ['en', 'de', 'fr'],
  defaultLocale: 'en',
  types: [person, organisation, post, page, settings, homepage],
  assetFields: { credit: f.string() },
  plugins: [seoPlugin],
})
export type Schema = typeof schema
