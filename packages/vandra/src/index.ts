/**
 * The package most projects install. For now it re-exports the schema entry
 * points from `@vandra/core`. The CLI and `defineConfig` arrive with M1.
 */
export {
  type AnyDoc,
  type AssetDoc,
  type Doc,
  type DocInput,
  defineFieldType,
  defineSchema,
  defineSchemaPlugin,
  defineType,
  f,
  type LocaleOf,
  type ResolvedAsset,
  type TypeName,
} from '@vandra/core'
