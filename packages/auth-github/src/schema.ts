/**
 * The schema half of `@vandracms/auth-github`: one account document per GitHub
 * user who has signed in, so history can show names and avatars without
 * asking GitHub. Add it to `schema.ts`:
 *
 * ```ts
 * import { githubSchema } from '@vandracms/auth-github/schema'
 * export default defineSchema({ types: [...], plugins: [githubSchema()] })
 * ```
 *
 * Only the plugin itself reads or writes these documents.
 */
import { defineSchemaPlugin, defineType, f } from '@vandracms/core'

export const PLUGIN_NAME = 'auth-github'
export const PREFIX = 'authGithub'
export const ACCOUNT_TYPE = 'authGithub.account'
export const SCHEMA_IMPORT = "import { githubSchema } from '@vandracms/auth-github/schema'"

const accountType = defineType({
  name: ACCOUNT_TYPE,
  description: 'A GitHub user who has signed in. Holds the public profile only, never a GitHub token.',
  fields: {
    githubId: f.number().required(),
    login: f.string().required(),
    name: f.string(),
    avatarUrl: f.string(),
    // Sessions that began at or before this time are refused: `authGithub.signOut` sets it.
    signedOutAt: f.datetime(),
  },
})

export function githubSchema() {
  return defineSchemaPlugin({ name: PLUGIN_NAME, prefix: PREFIX, types: [accountType] })
}
