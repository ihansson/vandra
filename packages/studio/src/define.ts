/**
 * `defineStudio` (spec section 08), the default export of a project's
 * `vandra.studio.ts`. The config is plain data that the `Studio` component
 * reads: plugins (inputs, document views, tools and slot overrides), the
 * project's own inputs and overrides, and the theme. The plugin contract
 * itself is core's `defineStudioPlugin`, re-exported here with React's
 * component type filled in.
 */
import {
  type StudioPlugin as CoreStudioPlugin,
  defineStudioPlugin as defineCoreStudioPlugin,
  type StudioPluginDef,
} from '@vandracms/core'
import {
  type Catalogue,
  canonicalLocale,
  checkCatalogues,
  FALLBACK_LOCALE,
  localeChain,
  type Message,
  mergeCatalogues,
  placeholders,
  type Strings,
} from '@vandracms/ui'
import { defineTheme, isTheme, type Theme, type ThemeInput } from '@vandracms/ui/theme'
import type { ComponentType } from 'react'
import { collectPlugins, type StudioCommandContext } from './plugins.js'
import { checkComponents, type StudioComponents } from './slots.js'
import { ENGLISH, type StudioCatalogue } from './strings/index.js'
import type { FieldInputProps } from './ui/fields.js'

export { defineTheme, type Theme, type ThemeInput }

/** A custom input gets the field's props and the Studio's strings, for its own words. */
export type StudioInput = ComponentType<FieldInputProps & { strings: Strings }>

/** The Studio half of a plugin, with React filled in as the component type. */
export type StudioPlugin = CoreStudioPlugin<ComponentType<any>, StudioCommandContext>

/**
 * Define a Studio plugin: core's `defineStudioPlugin` with React components.
 * A project can use it in `vandra.studio.ts` for views and tools of its own.
 */
export function defineStudioPlugin(
  def: StudioPluginDef<ComponentType<any>, StudioCommandContext>,
): StudioPlugin {
  return defineCoreStudioPlugin<ComponentType<any>, StudioCommandContext>(def)
}

export interface StudioConfig {
  plugins?: readonly StudioPlugin[]
  /** Custom inputs, keyed by the field type name in the manifest. These win over a plugin's. */
  inputs?: Record<string, StudioInput>
  /**
   * Colours, radius, density, fonts and brand, from `defineTheme` or as a
   * plain object. The default has no key colour: primary actions use the
   * text colour.
   */
  theme?: Theme | ThemeInput
  /** Replacements for named parts of the Studio. Each gets the slot's props and the default as `Default`. */
  components?: StudioComponents
  /**
   * The language of the Studio's own words, dates and numbers, as a BCP 47
   * tag such as `sv` or `pt-BR`. English (`en`) when left out, and the only
   * one that ships: any other needs its messages in `strings`, from the
   * project or a plugin.
   */
  locale?: string
  /**
   * Messages keyed by locale, then by name, such as
   * `{ sv: { 'document.publish': 'Publicera' } }`. They translate the
   * built-in English (`studioStrings` lists every name) and plugins' own,
   * or reword them: `{ en: { ... } }` wins over the built-in English. A
   * message missing from a locale falls back to English.
   */
  strings?: Record<string, StudioCatalogue>
}

/**
 * Check a Studio config and return it. Throws on an unknown slot name or
 * an unreadable theme, so a typo shows when the config loads, not as a
 * silently ignored key.
 */
export function defineStudio(config: StudioConfig = {}): StudioConfig {
  for (const [index, plugin] of (config.plugins ?? []).entries()) {
    if ((plugin as { '~vandra'?: unknown } | undefined)?.['~vandra'] !== 'studio-plugin')
      throw new Error(
        `defineStudio: plugins[${index}] is not a Studio plugin. Pass the Studio half, such as seoStudio() from 'vandra-plugin-seo/studio', not the plugin's schema or server half.`,
      )
    checkComponents(plugin.components as Record<string, unknown>, `Studio plugin "${plugin.name}"`)
  }
  checkComponents(config.components as Record<string, unknown> | undefined)
  collectPlugins(config)
  checkStrings(config)
  if (config.theme === undefined || isTheme(config.theme)) return config
  return { ...config, theme: defineTheme(config.theme) }
}

/** The config's theme, made with `defineTheme` when it was given as a plain object. */
export function resolveTheme(config: StudioConfig | undefined): Theme | undefined {
  const theme = config?.theme
  if (theme === undefined) return undefined
  return isTheme(theme) ? theme : defineTheme(theme)
}

/** The slot overrides of a config: plugins in order, then the project's own, so the project's win. */
export function collectComponents(config: StudioConfig | undefined): StudioComponents {
  const components: Record<string, unknown> = {}
  for (const plugin of config?.plugins ?? []) Object.assign(components, plugin.components)
  Object.assign(components, config?.components)
  return components as StudioComponents
}

/** Every custom input of a config, plugins first so the project's own win. */
export function collectInputs(config: StudioConfig | undefined): Record<string, StudioInput> {
  const inputs: Record<string, StudioInput> = {}
  for (const plugin of config?.plugins ?? []) Object.assign(inputs, plugin.inputs)
  Object.assign(inputs, config?.inputs)
  return inputs
}

/** The locale a config asks for, in its canonical case. */
export function resolveLocale(config: StudioConfig | undefined): string {
  return config?.locale ? canonicalLocale(config.locale) : FALLBACK_LOCALE
}

/**
 * Every message the Studio can show, keyed by locale: the built-in English,
 * then each plugin's in order, then the project's, later ones winning.
 */
export function collectStrings(config: StudioConfig | undefined): Record<string, Catalogue> {
  return mergeCatalogues(
    { [FALLBACK_LOCALE]: ENGLISH },
    ...(config?.plugins ?? []).map((plugin) => plugin.strings ?? {}),
    checkCatalogues(config?.strings, 'defineStudio'),
  )
}

/**
 * Check the locale and the project's messages: the locale is a BCP 47 tag
 * that some catalogue serves, every name is a built-in one, starts with
 * a configured plugin's name or with `schema.` (words from the schema), and a translation uses no placeholder the
 * English does not give (it may leave one out, as a plural's "one" form can).
 */
function checkStrings(config: StudioConfig): void {
  let locale: string
  try {
    locale = resolveLocale(config)
  } catch {
    throw new Error(
      `defineStudio: locale "${config.locale}" is not a locale. Use a BCP 47 tag, such as "sv" or "pt-BR".`,
    )
  }
  const own = checkCatalogues(config.strings, 'defineStudio')
  const all = collectStrings(config)
  const english = all[FALLBACK_LOCALE] as Catalogue
  const plugins = (config.plugins ?? []).map((plugin) => `${plugin.name}.`)
  for (const [tag, catalogue] of Object.entries(own))
    for (const [key, message] of Object.entries(catalogue)) {
      // Words from the schema, such as group titles, translated by their path. They have no English here.
      if (key.startsWith('schema.')) continue
      const source: Message | undefined = english[key]
      if (source === undefined) {
        const owner = plugins.find((prefix) => key.startsWith(prefix))
        throw new Error(
          owner
            ? `defineStudio: strings.${tag}["${key}"] is not a message of the plugin "${owner.slice(0, -1)}".`
            : `defineStudio: strings.${tag}["${key}"] is not a Studio message. The names are listed in studioStrings from '@vandracms/studio'.`,
        )
      }
      const known = placeholders(source)
      // A name from the schema comes as written and lowered: either may be used.
      for (const name of [...known]) if (name.endsWith('Lower')) known.add(name.slice(0, -'Lower'.length))
      const unknown = [...placeholders(message)].filter((name) => !known.has(name))
      if (unknown.length)
        throw new Error(
          `defineStudio: strings.${tag}["${key}"] uses {${unknown.join('}, {')}}, which the English does not give. It can use ${known.size ? `{${[...known].join('}, {')}}` : 'no placeholders'}.`,
        )
    }
  const served = localeChain(locale).some((tag) => tag !== FALLBACK_LOCALE && all[tag])
  if (locale.split('-')[0] !== FALLBACK_LOCALE && !served)
    throw new Error(
      `defineStudio: there are no messages for the locale "${locale}". Vandra ships English only; give a translation as strings: { ${JSON.stringify(locale)}: { ... } }.`,
    )
}
