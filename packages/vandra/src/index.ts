/**
 * The package most projects install. For now it re-exports the schema entry
 * points and the config and plugin entry points from `@vandra/core`. The CLI
 * arrives with M1.
 */
export {
  type AnyDoc,
  type AssetDoc,
  type Config,
  type Doc,
  type DocInput,
  defineConfig,
  defineFieldType,
  defineOperation,
  definePlugin,
  defineSchema,
  defineSchemaPlugin,
  defineType,
  f,
  type LocaleOf,
  type ResolvedAsset,
  s,
  type TypeName,
} from '@vandra/core'
