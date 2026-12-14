/**
 * `defineStudio` (spec section 08). The plugin contract itself is core's
 * `defineStudioPlugin`. Studio plugins are an M4 feature and nothing loads a
 * `vandra.studio.ts` file yet, so this stays thin: the config is plain data
 * that the `Studio` component reads, and only `inputs` is honoured so far.
 */
import type { StudioPlugin as CoreStudioPlugin } from '@vandra/core'
import type { ComponentType } from 'react'
import type { FieldInputProps } from './ui/fields.js'

export type StudioInput = ComponentType<FieldInputProps>

/** The Studio half of a plugin, with React filled in as the component type. */
export type StudioPlugin = CoreStudioPlugin<ComponentType<any>>

export interface StudioConfig {
  plugins?: readonly StudioPlugin[]
  /** Custom inputs, keyed by the field type name in the manifest. These win over a plugin's. */
  inputs?: Record<string, StudioInput>
}

export function defineStudio(config: StudioConfig = {}): StudioConfig {
  return config
}

/** Every custom input of a config, plugins first so the project's own win. */
export function collectInputs(config: StudioConfig | undefined): Record<string, StudioInput> {
  const inputs: Record<string, StudioInput> = {}
  for (const plugin of config?.plugins ?? []) Object.assign(inputs, plugin.inputs)
  Object.assign(inputs, config?.inputs)
  return inputs
}
