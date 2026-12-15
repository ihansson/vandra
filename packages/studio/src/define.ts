/**
 * `defineStudio` (spec section 08). The plugin contract itself is core's
 * `defineStudioPlugin`. Studio plugins are an M4 feature and nothing loads a
 * `vandra.studio.ts` file yet, so this stays thin: the config is plain data
 * that the `Studio` component reads. `inputs`, `theme` and `components` are
 * honoured; a plugin's `views` and `tools` are not drawn yet.
 */
import type { StudioPlugin as CoreStudioPlugin } from '@vandra/core'
import { defineTheme, isTheme, type Theme, type ThemeInput } from '@vandra/ui/theme'
import type { ComponentType } from 'react'
import { checkComponents, type StudioComponents } from './slots.js'
import type { FieldInputProps } from './ui/fields.js'

export { defineTheme, type Theme, type ThemeInput }

export type StudioInput = ComponentType<FieldInputProps>

/** The Studio half of a plugin, with React filled in as the component type. */
export type StudioPlugin = CoreStudioPlugin<ComponentType<any>>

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
  checkComponents(config.components as Record<string, unknown> | undefined)
  if (config.theme === undefined || isTheme(config.theme)) return config
  return { ...config, theme: defineTheme(config.theme) }
}

/** The config's theme, made with `defineTheme` when it was given as a plain object. */
export function resolveTheme(config: StudioConfig | undefined): Theme | undefined {
  const theme = config?.theme
  if (theme === undefined) return undefined
  return isTheme(theme) ? theme : defineTheme(theme)
}

/**
 * The slot overrides of a config. Only the project sets them for now: core's
 * Studio plugin contract has no `components` yet, and when it gains one the
 * project's overrides will still win over a plugin's.
 */
export function collectComponents(config: StudioConfig | undefined): StudioComponents {
  return { ...config?.components }
}

/** Every custom input of a config, plugins first so the project's own win. */
export function collectInputs(config: StudioConfig | undefined): Record<string, StudioInput> {
  const inputs: Record<string, StudioInput> = {}
  for (const plugin of config?.plugins ?? []) Object.assign(inputs, plugin.inputs)
  Object.assign(inputs, config?.inputs)
  return inputs
}
