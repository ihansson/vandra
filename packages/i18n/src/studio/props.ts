/**
 * What the Studio hands a plugin view and tool, written out here so this
 * package never imports `@vandracms/studio` (spec section 11). The Studio's
 * `DocumentViewProps` and `ToolProps` fit these.
 */
import type {
  BuiltinInput,
  BuiltinOutput,
  SchemaManifest,
  StoreCapabilities,
  TypeManifest,
} from '@vandracms/core'

type Operation =
  | 'documents.translations'
  | 'documents.get'
  | 'documents.query'
  | 'documents.patch'
  | 'documents.createTranslation'

/** The operations the translation workflow calls. */
export type I18nApi = { [N in Operation]: (input: BuiltinInput<N>) => Promise<BuiltinOutput<N>> }

type Doc = Record<string, unknown>

export interface TranslationsViewProps {
  documentId: string
  schemaType: TypeManifest
  /** The document as the editor sees it. A change to its `_rev` reloads the view. */
  document: Doc | null
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  api: I18nApi
  navigate(route: string): void
}

export interface TranslationsToolProps {
  route: string
  navigateTool(route: string): void
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  api: I18nApi
  navigate(route: string): void
}
