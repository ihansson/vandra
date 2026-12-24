import { githubSchema } from '@vandracms/auth-github/schema'
import { oidcSchema } from '@vandracms/auth-oidc/schema'
import { tokenSchema } from '@vandracms/auth-token/schema'
import { releasesSchema } from '@vandracms/releases/schema'
import { defineSchema, defineType, f, markdownBlocks } from 'vandra'

/**
 * The content model, the same in every mode. The plugin schemas hold the
 * API tokens, GitHub accounts and OpenID Connect accounts of a hosted server,
 * and the releases; they are hidden from the Studio, queries and MCP. The
 * account types are unused when the project runs from local files.
 *
 * Pages and settings are in one language. News is translated, one document
 * per language, which the Translations tab in the Studio (`vandra.studio.ts`)
 * works on.
 */
export const schema = defineSchema({
  locales: ['en', 'de'],
  defaultLocale: 'en',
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
    defineType({
      name: 'news',
      description: 'A news item, translated: one document per language.',
      localized: true,
      fields: {
        title: f.string().required(),
        summary: f.string(),
      },
    }),
  ],
  plugins: [tokenSchema(), githubSchema(), oidcSchema(), releasesSchema()],
})

export type Schema = typeof schema
