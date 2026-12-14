import { defineSchema, defineType, f, markdownBlocks } from 'vandra'

/**
 * The content model. Each type is a folder under content/ and each document
 * one JSON file in it. The frontend's query types are inferred from this
 * file, so a query that names a missing field fails to compile.
 */
export const schema = defineSchema({
  types: [
    defineType({
      name: 'page',
      description: 'A page of the site.',
      fields: {
        title: f.string().required(),
        slug: f
          .string({
            description: 'The page\'s URL path, such as "about" for /about. Letters, digits and hyphens.',
          })
          .required()
          .unique(),
        description: f.string({ description: 'One or two sentences for search results and link previews.' }),
        image: f.asset({ accept: 'image/*' }),
        // Text with links, plus code blocks, images by URL, tables and rules,
        // which an agent can also write as Markdown.
        body: f.richText({ blocks: markdownBlocks }),
      },
    }),
    defineType({
      name: 'settings',
      singleton: true,
      description: 'Site-wide settings.',
      fields: {
        title: f.string().required(),
        description: f.string(),
        homepage: f.reference('page', { description: 'The page shown at /.' }).required(),
        navigation: f.array(f.reference('page')),
      },
    }),
  ],
})

export type Schema = typeof schema
