import { githubSchema } from '@vandra/auth-github/schema'
import { tokenSchema } from '@vandra/auth-token/schema'
import { defineSchema, defineType, f, markdownBlocks } from 'vandra'

/**
 * The content model, the same in every mode. The two plugin schemas hold the
 * API tokens and GitHub accounts of a hosted server; they are hidden from the
 * Studio, queries and MCP, and unused when the project runs from local files.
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
  plugins: [tokenSchema(), githubSchema()],
})

export type Schema = typeof schema
