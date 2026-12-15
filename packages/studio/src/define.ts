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
} from '@vandra/core'
import { defineTheme, isTheme, type Theme, type ThemeInput } from '@vandra/ui/theme'
import type { ComponentType } from 'react'
import { collectPlugins } from './plugins.js'
import { checkComponents, type StudioComponents } from './slots.js'
import type { FieldInputProps } from './ui/fields.js'

export { defineTheme, type Theme, type ThemeInput }

export type StudioInput = ComponentType<FieldInputProps>

/** The Studio half of a plugin, with React filled in as the component type. */
export type StudioPlugin = CoreStudioPlugin<ComponentType<any>>

/**
 * Define a Studio plugin: core's `defineStudioPlugin` with React components.
 * A project can use it in `vandra.studio.ts` for views and tools of its own.
 */
export function defineStudioPlugin(def: StudioPluginDef<ComponentType<any>>): StudioPlugin {
  return defineCoreStudioPlugin<ComponentType<any>>(def)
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
