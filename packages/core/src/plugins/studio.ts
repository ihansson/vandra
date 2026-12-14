/**
 * The Studio half of a plugin (spec section 08), as a contract only. Core has
 * no React, so the component type is a parameter that `@vandra/studio` fills
 * in. Nothing here imports server code, and nothing on the server reads it.
 */
import { VandraError } from '../errors.js'
import { PLUGIN_NAME_PATTERN } from './plugin.js'

export interface StudioPluginDef<Component = unknown> {
  /** The same name as the plugin's other halves. */
  name: string
  /** Custom inputs, keyed by the field type name in the manifest, such as `seo.group`. */
  inputs?: Record<string, Component>
  /** Extra panels beside a document's form, keyed by a name the plugin picks. */
  views?: Record<string, Component>
  /** Top-level Studio screens, keyed by a name the plugin picks. */
  tools?: Record<string, Component>
}

export interface StudioPlugin<Component = unknown> {
  readonly name: string
  readonly inputs: Readonly<Record<string, Component>>
  readonly views: Readonly<Record<string, Component>>
  readonly tools: Readonly<Record<string, Component>>
  readonly '~vandra': 'studio-plugin'
}

/** Define the Studio half of a plugin. */
export function defineStudioPlugin<Component = unknown>(
  def: StudioPluginDef<Component>,
): StudioPlugin<Component> {
  if (typeof def.name !== 'string' || !PLUGIN_NAME_PATTERN.test(def.name))
    throw new VandraError(
      'invalid_schema',
      `"${String(def.name)}" is not a valid plugin name. Use lowercase words joined by hyphens, such as "seo".`,
    )
  for (const typeName of Object.keys(def.inputs ?? {}))
    if (!typeName.includes('.'))
      throw new VandraError(
        'invalid_schema',
        `Studio plugin "${def.name}": the input "${typeName}" must be keyed by a plugin field type name, such as "seo.group".`,
      )
  return Object.freeze({
    name: def.name,
    inputs: Object.freeze({ ...def.inputs }),
    views: Object.freeze({ ...def.views }),
    tools: Object.freeze({ ...def.tools }),
    '~vandra': 'studio-plugin' as const,
  })
}
