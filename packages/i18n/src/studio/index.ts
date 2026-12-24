/**
 * The Studio half of `@vandracms/i18n`: the translation workflow. Register it
 * in the Studio config, with the schema so the Translations tab shows only
 * on types that are translated:
 *
 * ```ts
 * import { i18nStudio } from '@vandracms/i18n/studio'
 * import schema from './schema'
 * export default defineStudio({ plugins: [i18nStudio({ schema })] })
 * ```
 *
 * It depends on React, `@vandracms/ui` and core's plugin contract, never on
 * `@vandracms/studio`, which nothing may depend on (spec section 11).
 */
import { defineStudioPlugin, type SchemaManifest, type StudioPlugin } from '@vandracms/core'
import type { ComponentType } from 'react'
import { translatedTypes } from '../status.js'
import { I18N_ENGLISH } from './strings.js'
import { TranslationsTool } from './TranslationsTool.js'
import { TranslationsView } from './TranslationsView.js'

export type { I18nApi, TranslationsToolProps, TranslationsViewProps } from './props.js'
export { I18N_ENGLISH, type I18nStringKey } from './strings.js'
export { TranslationsTool, TranslationsView }

export interface I18nStudioOptions {
  /**
   * The project's schema, or its manifest. The Translations tab then shows
   * only on types localised per document or with localised fields. Without
   * it the tab is on every type and says so where there is nothing to translate.
   */
  schema?: { toJSON(): SchemaManifest } | SchemaManifest
  /** The types that get the tab, in place of the ones the schema says. */
  types?: readonly string[]
}

function manifestOf(schema: I18nStudioOptions['schema']): SchemaManifest | undefined {
  if (!schema) return undefined
  return 'toJSON' in schema && typeof schema.toJSON === 'function'
    ? schema.toJSON()
    : (schema as SchemaManifest)
}

/** The Studio plugin: a Translations tab on documents and a Translations screen on the rail. */
export function i18nStudio(options: I18nStudioOptions = {}): StudioPlugin<ComponentType<any>> {
  const manifest = manifestOf(options.schema)
  const types = options.types ?? (manifest ? translatedTypes(manifest).map((type) => type.name) : undefined)
  return defineStudioPlugin<ComponentType<any>>({
    name: 'i18n',
    views: {
      translations: {
        title: 'i18n.title',
        component: TranslationsView,
        ...(types ? { types } : {}),
      },
    },
    tools: { translations: { title: 'i18n.title', component: TranslationsTool } },
    strings: { en: I18N_ENGLISH },
  })
}
