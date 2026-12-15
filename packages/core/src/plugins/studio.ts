/**
 * The Studio half of a plugin (spec section 08), as a contract only. Core has
 * no React, so the component type is a parameter that `@vandra/studio` fills
 * in. Nothing here imports server code, and nothing on the server reads it.
 */
import { VandraError } from '../errors.js'
import { PLUGIN_NAME_PATTERN } from './plugin.js'

/**
 * A document view: a tab under the document's title, beside Edit and
 * History. Give a bare component for a tab named after its key, or this
 * object for a title of its own and a narrower set of types.
 */
export interface StudioViewDef<Component = unknown> {
  /** The tab's label. Defaults to the key, written as words. */
  title?: string
  component: Component
  /** Only documents of these types get the tab. Every type when left out. */
  types?: readonly string[]
}

/** A tool: a screen of its own with a button on the Studio's rail. */
export interface StudioToolDef<Component = unknown> {
  /** The button's label and the screen's heading. Defaults to the key, written as words. */
  title?: string
  component: Component
  /** An icon component for the rail. The Studio draws the title's first letter when there is none. */
  icon?: Component
}

export interface StudioView<Component = unknown> {
  readonly title: string
  readonly component: Component
  readonly types?: readonly string[]
}

export interface StudioTool<Component = unknown> {
  readonly title: string
  readonly component: Component
  readonly icon?: Component
}

export interface StudioPluginDef<Component = unknown> {
  /** The same name as the plugin's other halves. */
  name: string
  /** Custom inputs, keyed by the field type name in the manifest, such as `seo.group`. */
  inputs?: Record<string, Component>
  /** Document views, shown as tabs under a document's title. Keyed by a name the plugin picks. */
  views?: Record<string, Component | StudioViewDef<Component>>
  /** Top-level Studio screens, on the rail. Keyed by a name the plugin picks. */
  tools?: Record<string, Component | StudioToolDef<Component>>
  /**
   * Replacements for named parts of the Studio, keyed by slot name. The
   * Studio checks the names. A project's own replacement wins over a
   * plugin's, and a later plugin's over an earlier one's.
   */
  components?: Record<string, Component>
}

export interface StudioPlugin<Component = unknown> {
  readonly name: string
  readonly inputs: Readonly<Record<string, Component>>
  readonly views: Readonly<Record<string, StudioView<Component>>>
  readonly tools: Readonly<Record<string, StudioTool<Component>>>
  readonly components: Readonly<Record<string, Component>>
  readonly '~vandra': 'studio-plugin'
}

/** A key the Studio can put in an address: `#/tool/<key>`, `#/doc/<id>/view/<key>`. */
const KEY_PATTERN = /^[a-z][a-z0-9-]*$/

/** `word-count` becomes `Word count`. */
function words(key: string): string {
  const text = key.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A function, or an object React treats as a component (`memo`, `forwardRef`, `lazy`). */
const isComponent = (value: unknown) =>
  typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value)

function fail(plugin: string, message: string): never {
  throw new VandraError('invalid_schema', `Studio plugin "${plugin}": ${message}`)
}

function entry<Def extends { title?: string; component: unknown }>(
  plugin: string,
  kind: 'view' | 'tool',
  key: string,
  value: unknown,
): Def & { title: string } {
  if (!KEY_PATTERN.test(key))
    fail(
      plugin,
      `the ${kind} "${key}" needs a key of lowercase words joined by hyphens, such as "word-count".`,
    )
  const def = (isComponent(value) ? { component: value } : value) as Def | undefined
  if (typeof def !== 'object' || def === null || !isComponent(def.component))
    fail(plugin, `the ${kind} "${key}" must be a component, or an object with a component.`)
  if (def.title !== undefined && (typeof def.title !== 'string' || def.title.trim() === ''))
    fail(plugin, `the ${kind} "${key}" has an empty title.`)
  return { ...def, title: def.title ?? words(key) }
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
      fail(
        def.name,
        `the input "${typeName}" must be keyed by a plugin field type name, such as "seo.group".`,
      )

  const views: Record<string, StudioView<Component>> = {}
  for (const [key, value] of Object.entries(def.views ?? {})) {
    const view = entry<StudioViewDef<Component>>(def.name, 'view', key, value)
    if (
      view.types !== undefined &&
      (!Array.isArray(view.types) || view.types.some((type) => typeof type !== 'string'))
    )
      fail(def.name, `the view "${key}" lists its types as an array of type names.`)
    views[key] = Object.freeze({
      title: view.title,
      component: view.component,
      ...(view.types ? { types: Object.freeze([...view.types]) } : {}),
    })
  }
  const tools: Record<string, StudioTool<Component>> = {}
  for (const [key, value] of Object.entries(def.tools ?? {})) {
    const tool = entry<StudioToolDef<Component>>(def.name, 'tool', key, value)
    if (tool.icon !== undefined && !isComponent(tool.icon))
      fail(def.name, `the tool "${key}" has an icon that is not a component.`)
    tools[key] = Object.freeze({
      title: tool.title,
      component: tool.component,
      ...(tool.icon ? { icon: tool.icon } : {}),
    })
  }
  for (const [slot, component] of Object.entries(def.components ?? {}))
    if (!isComponent(component)) fail(def.name, `components.${slot} must be a component.`)

  return Object.freeze({
    name: def.name,
    inputs: Object.freeze({ ...def.inputs }),
    views: Object.freeze(views),
    tools: Object.freeze(tools),
    components: Object.freeze({ ...def.components }),
    '~vandra': 'studio-plugin' as const,
  })
}
