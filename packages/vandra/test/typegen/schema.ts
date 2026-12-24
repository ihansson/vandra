/** A schema with every field kind, for `vandra typegen`. */
import { defineFieldType, defineSchema, defineSchemaPlugin, defineType, f } from '@vandracms/core'

const seo = defineFieldType(
  'seo.meta',
  f.object({ title: f.string(), noIndex: f.boolean() }, { description: 'Search engine settings.' }),
)

export const schema = defineSchema({
  locales: ['en', 'sv', 'pt-BR'],
  assetFields: { credit: f.string() },
  types: [
    defineType({
      name: 'blogPost',
      description: 'An article on the blog.',
      fields: {
        title: f.string({ description: 'The headline.' }).required(),
        summary: f.string().localized(),
        tagline: f.string().required().localized(),
        views: f.number(),
        featured: f.boolean().default(false),
        publishedAt: f.datetime(),
        day: f.date(),
        status: f.enum(['idea', 'writing', 'done']).required(),
        extra: f.json(),
        seo,
        author: f.reference('person').required(),
        related: f.array(f.reference(['blogPost', 'page'])),
        tags: f.array(f.string()),
        cover: f.asset({ accept: 'image/*', fields: { caption: f.string().required() } }),
        gallery: f.array(f.asset()),
        attachment: f.asset(),
        links: f.array(f.object({ label: f.string().required(), url: f.string() })),
        hero: f.union({
          image: f.object({ image: f.asset().required() }),
          quote: f.object({ text: f.string().required(), by: f.string() }),
        }),
        sections: f.array(
          f.union({
            text: f.object({ body: f.richText() }),
            cta: f.object({ label: f.string() }),
          }),
        ),
        body: f.richText({
          blocks: { callout: f.object({ tone: f.enum(['info', 'warning']) }) },
          annotations: {
            link: f.object({ href: f.string().required() }),
            footnote: f.object({ note: f.string() }),
          },
        }),
        plain: f.richText({ annotations: {} }),
        empty: f.object({}),
      },
    }),
    defineType({ name: 'person', fields: { name: f.string().required() } }),
    defineType({
      name: 'page',
      localized: true,
      fields: { title: f.string().required(), body: f.richText() },
    }),
    defineType({ name: 'settings', singleton: true, fields: { siteName: f.string() } }),
    // Takes the name the file gives its own Ref helper.
    defineType({ name: 'ref', fields: { note: f.string() } }),
  ],
  plugins: [
    defineSchemaPlugin({
      name: 'redirects',
      prefix: 'redirects',
      types: [
        defineType({ name: 'redirects.rule', fields: { from: f.string().required(), to: f.string() } }),
      ],
    }),
  ],
})

export type Schema = typeof schema
