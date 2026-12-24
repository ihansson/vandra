/**
 * The schema half of `@vandracms/auth-token`: the document type that holds
 * stored tokens. Add it to `schema.ts`:
 *
 * ```ts
 * import { tokenSchema } from '@vandracms/auth-token/schema'
 * export default defineSchema({ types: [...], plugins: [tokenSchema()] })
 * ```
 *
 * A token document holds a hash of the token, never the token. Only the
 * plugin itself can read or write these documents, so they do not appear in
 * the Studio, in queries or in tool lists.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'auth-token'
export const PREFIX = 'authToken'
export const TOKEN_TYPE = 'authToken.token'
/** The line the startup error asks for when the schema half is missing. */
export const SCHEMA_IMPORT = "import { tokenSchema } from '@vandracms/auth-token/schema'"

export const SCOPES = ['read', 'draft', 'write'] as const
export type TokenScope = (typeof SCOPES)[number]

const tokenType = defineType({
  name: TOKEN_TYPE,
  description: 'An API or agent token. Holds a hash of the token, never the token.',
  fields: {
    name: f.string().required().describe('What the token is for, shown in history.'),
    hash: f.string().required().describe('"sha256:" and the hex SHA-256 of the whole token.'),
    scope: f.string().required().describe('read, draft or write.'),
    types: f.array(f.string()).describe('The document types the token is limited to. Absent means all.'),
    roles: f
      .array(f.string())
      .describe('The roles its creator held when it was made, which limit what the scope allows.'),
    createdBy: f.string().describe('The actor id that created the token.'),
    expiresAt: f.datetime(),
    revokedAt: f.datetime(),
  },
})

export function tokenSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [tokenType] })
}
