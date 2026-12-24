import { defineSchema, defineType, f } from 'vandra'

/**
 * The documentation site's content model. The docs are Vandra content in
 * content/, edited in the Studio (`pnpm studio`) or by an agent over MCP.
 */
export const schema = defineSchema({
  types: [
    defineType({
      name: 'doc',
      description: 'A page of the documentation.',
      fields: {
        title: f.string().required(),
        slug: f
          .string({
            description: 'The URL path under /docs/, such as "getting-started". Letters, digits and hyphens.',
          })
          .required()
          .unique(),
        summary: f.string({ description: 'One sentence, shown under the title and in search results.' }),
        body: f.richText({
          annotations: { link: f.object({ href: f.string().required() }) },
          blocks: {
            code: f.object(
              {
                language: f.string({ description: 'Such as ts, sh or json.' }),
                code: f.string().required(),
              },
              { description: 'A code sample, shown as written.' },
            ),
            table: f.object(
              {
                rows: f.array(f.object({ cells: f.array(f.string()) })).required(),
              },
              { description: 'A table. The first row is the header.' },
            ),
          },
        }),
      },
    }),
    defineType({
      name: 'settings',
      singleton: true,
      description: 'The title of the docs, and the sidebar: groups of pages, in order.',
      fields: {
        title: f.string().required(),
        description: f.string(),
        sidebar: f.array(
          f.object({ title: f.string().required(), pages: f.array(f.reference('doc')).required() }),
        ),
      },
    }),
  ],
})

export type Schema = typeof schema
