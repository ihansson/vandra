/**
 * The package most projects install. It re-exports the schema entry points
 * and the config and plugin entry points from `@vandracms/core`. The CLI lives
 * in `./cli` and is reachable from code as `vandra/cli`.
 */
export {
  type AnyDoc,
  type AssetDoc,
  type Config,
  type Doc,
  type DocInput,
  defineConfig,
  defineFieldType,
  defineMigration,
  defineOperation,
  definePlugin,
  defineSchema,
  defineSchemaPlugin,
  defineType,
  f,
  type LocaleOf,
  markdownBlocks,
  markdownRichTable,
  type ResolvedAsset,
  type Session,
  type SessionCookie,
  type SessionCookieOptions,
  s,
  sessionCookie,
  type TypeName,
} from '@vandracms/core'
