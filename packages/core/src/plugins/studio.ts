/**
 * The Studio half of a plugin (spec section 08), as a contract only. Core has
 * no React, so the component type is a parameter that `@vandracms/studio` fills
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
  /**
   * The permission the tool's screen needs, such as `authToken.manage`. The
   * Studio leaves the tool off the rail and out of the palette for anyone who
   * does not hold it. Every operation the screen calls still checks.
   */
  permission?: string
}

/**
 * A document action: an entry in the open document's actions menu and in
 * the command palette, after the Studio's own. Choosing it draws the
 * component, which opens a dialog of its own and closes it when done.
 */
export interface StudioActionDef<Component = unknown> {
  /** The menu entry's label. Defaults to the key, written as words. */
  title?: string
  component: Component
  /**
   * The permission the action needs, such as `documents.publish`. The
   * Studio leaves the action out for anyone who does not hold it, and, for
   * a permission of a document operation that `system.permissions` answers
   * per document, for a document the access rules would refuse. Every
   * operation the action calls still checks.
   */
  permission?: string
  /** Only documents of these types get the action. Every type when left out. */
  types?: readonly string[]
}

/** A badge: a few words beside the document's state in its header, such as when it is scheduled to publish. */
export interface StudioBadgeDef<Component = unknown> {
  component: Component
  /** Only documents of these types get the badge. Every type when left out. */
  types?: readonly string[]
}

/**
 * A marker: a small mark beside a field's label, such as how many comments
 * the field has. The Studio draws every plugin's markers on every field the
 * form draws, in plugin order, so a marker draws nothing when it has nothing
 * to say about that field.
 */
export interface StudioMarkerDef<Component = unknown> {
  component: Component
  /** Only fields of documents of these types get the marker. Every type when left out. */
  types?: readonly string[]
}

/**
 * A command in the Studio's command palette. `run` is given what the Studio
 * knows at that moment (its operations, a way to navigate, the open document
 * for a document command), as the Studio defines it. Core leaves its shape
 * to the Studio, as it does a component's.
 */
export interface StudioCommandDef<Context = unknown> {
  /** The palette's label. A message name of the plugin's is shown translated. Defaults to the key, written as words. */
  title?: string
  run(context: Context): unknown
  /**
   * `global` (the default) is offered everywhere; `document` only while a
   * document is open, under that document's commands.
   */
  scope?: 'global' | 'document'
  /** For a document command: only documents of these types get it. Every type when left out. */
  types?: readonly string[]
  /** The permission the command needs. The Studio leaves it out of the palette for anyone who does not hold it. */
  permission?: string
  /** More words the palette's search should find it by. */
  keywords?: readonly string[]
}

export interface StudioCommand<Context = unknown> {
  readonly title: string
  readonly run: (context: Context) => unknown
  readonly scope: 'global' | 'document'
  readonly types?: readonly string[]
  readonly permission?: string
  readonly keywords?: readonly string[]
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
  readonly permission?: string
}

export interface StudioAction<Component = unknown> {
  readonly title: string
  readonly component: Component
  readonly permission?: string
  readonly types?: readonly string[]
}

export interface StudioBadge<Component = unknown> {
  readonly component: Component
  readonly types?: readonly string[]
}

export interface StudioMarker<Component = unknown> {
  readonly component: Component
  readonly types?: readonly string[]
}

/**
 * A UI message: a string with `{name}` placeholders, or plural forms chosen
 * by the `count` value (`other` is required).
 */
export type StudioMessage =
  string | { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string }

/** Messages keyed by locale, then by name. */
export type StudioStrings = Record<string, Record<string, StudioMessage>>

export interface StudioPluginDef<Component = unknown, CommandContext = unknown> {
  /** The same name as the plugin's other halves. */
  name: string
  /** Custom inputs, keyed by the field type name in the manifest, such as `seo.group`. */
  inputs?: Record<string, Component>
  /** Document views, shown as tabs under a document's title. Keyed by a name the plugin picks. */
  views?: Record<string, Component | StudioViewDef<Component>>
  /** Top-level Studio screens, on the rail. Keyed by a name the plugin picks. */
  tools?: Record<string, Component | StudioToolDef<Component>>
  /** Actions on the open document, in its actions menu. Keyed by a name the plugin picks. */
  actions?: Record<string, Component | StudioActionDef<Component>>
  /** Badges in the document header, beside the document's state. Keyed by a name the plugin picks. */
  badges?: Record<string, Component | StudioBadgeDef<Component>>
  /** Markers beside a field's label, such as a count of comments. Keyed by a name the plugin picks. */
  markers?: Record<string, Component | StudioMarkerDef<Component>>
  /** Commands for the palette, keyed by a name the plugin picks. */
  commands?: Record<string, StudioCommandDef<CommandContext>>
  /**
   * Replacements for named parts of the Studio, keyed by slot name. The
   * Studio checks the names. A project's own replacement wins over a
   * plugin's, and a later plugin's over an earlier one's.
   */
  components?: Record<string, Component>
  /**
   * The plugin's UI text, keyed by locale and then by message name, such as
   * `{ en: { 'seo.score': 'Score {score}' } }`. Every name starts with the
   * plugin's name and a dot, and English is required, since it is what
   * every other locale falls back to. A view or tool title that is one of
   * these names is shown translated. A project's `defineStudio({ strings })`
   * can translate or reword them.
   */
  strings?: StudioStrings
}

export interface StudioPlugin<Component = unknown, CommandContext = unknown> {
  readonly name: string
  readonly inputs: Readonly<Record<string, Component>>
  readonly views: Readonly<Record<string, StudioView<Component>>>
  readonly tools: Readonly<Record<string, StudioTool<Component>>>
  readonly actions: Readonly<Record<string, StudioAction<Component>>>
  readonly badges: Readonly<Record<string, StudioBadge<Component>>>
  readonly markers: Readonly<Record<string, StudioMarker<Component>>>
  readonly commands: Readonly<Record<string, StudioCommand<CommandContext>>>
  readonly components: Readonly<Record<string, Component>>
  readonly strings: Readonly<Record<string, Readonly<Record<string, StudioMessage>>>>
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
  kind: 'view' | 'tool' | 'action' | 'badge' | 'marker',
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
export function defineStudioPlugin<Component = unknown, CommandContext = unknown>(
  def: StudioPluginDef<Component, CommandContext>,
): StudioPlugin<Component, CommandContext> {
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
    checkTypes(def.name, 'view', key, view.types)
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
    if (tool.permission !== undefined && (typeof tool.permission !== 'string' || !tool.permission.trim()))
      fail(def.name, `the tool "${key}" names its permission as a string, such as "authToken.manage".`)
    tools[key] = Object.freeze({
      title: tool.title,
      component: tool.component,
      ...(tool.icon ? { icon: tool.icon } : {}),
      ...(tool.permission ? { permission: tool.permission } : {}),
    })
  }
  const actions: Record<string, StudioAction<Component>> = {}
  for (const [key, value] of Object.entries(def.actions ?? {})) {
    const action = entry<StudioActionDef<Component>>(def.name, 'action', key, value)
    checkTypes(def.name, 'action', key, action.types)
    if (
      action.permission !== undefined &&
      (typeof action.permission !== 'string' || !action.permission.trim())
    )
      fail(def.name, `the action "${key}" names its permission as a string, such as "documents.publish".`)
    actions[key] = Object.freeze({
      title: action.title,
      component: action.component,
      ...(action.permission ? { permission: action.permission } : {}),
      ...(action.types ? { types: Object.freeze([...action.types]) } : {}),
    })
  }
  const badges: Record<string, StudioBadge<Component>> = {}
  for (const [key, value] of Object.entries(def.badges ?? {})) {
    const badge = entry<StudioBadgeDef<Component>>(def.name, 'badge', key, value)
    checkTypes(def.name, 'badge', key, badge.types)
    badges[key] = Object.freeze({
      component: badge.component,
      ...(badge.types ? { types: Object.freeze([...badge.types]) } : {}),
    })
  }
  const markers: Record<string, StudioMarker<Component>> = {}
  for (const [key, value] of Object.entries(def.markers ?? {})) {
    const marker = entry<StudioMarkerDef<Component>>(def.name, 'marker', key, value)
    checkTypes(def.name, 'marker', key, marker.types)
    markers[key] = Object.freeze({
      component: marker.component,
      ...(marker.types ? { types: Object.freeze([...marker.types]) } : {}),
    })
  }
  const commands: Record<string, StudioCommand<CommandContext>> = {}
  for (const [key, command] of Object.entries(def.commands ?? {})) {
    if (!KEY_PATTERN.test(key))
      fail(
        def.name,
        `the command "${key}" needs a key of lowercase words joined by hyphens, such as "copy-link".`,
      )
    if (typeof command !== 'object' || command === null || typeof command.run !== 'function')
      fail(def.name, `the command "${key}" must be an object with a run function.`)
    if (command.title !== undefined && (typeof command.title !== 'string' || command.title.trim() === ''))
      fail(def.name, `the command "${key}" has an empty title.`)
    if (command.scope !== undefined && command.scope !== 'global' && command.scope !== 'document')
      fail(def.name, `the command "${key}" has scope "${String(command.scope)}"; use "global" or "document".`)
    if (
      command.types !== undefined &&
      (command.scope !== 'document' ||
        !Array.isArray(command.types) ||
        command.types.some((type) => typeof type !== 'string'))
    )
      fail(
        def.name,
        `the command "${key}" lists types, which only a command with scope "document" has, as an array of type names.`,
      )
    if (
      command.permission !== undefined &&
      (typeof command.permission !== 'string' || !command.permission.trim())
    )
      fail(def.name, `the command "${key}" names its permission as a string, such as "authToken.manage".`)
    if (
      command.keywords !== undefined &&
      (!Array.isArray(command.keywords) || command.keywords.some((word) => typeof word !== 'string'))
    )
      fail(def.name, `the command "${key}" lists its keywords as an array of strings.`)
    commands[key] = Object.freeze({
      title: command.title ?? words(key),
      run: command.run,
      scope: command.scope ?? 'global',
      ...(command.types ? { types: Object.freeze([...command.types]) } : {}),
      ...(command.permission ? { permission: command.permission } : {}),
      ...(command.keywords ? { keywords: Object.freeze([...command.keywords]) } : {}),
    })
  }
  for (const [slot, component] of Object.entries(def.components ?? {}))
    if (!isComponent(component)) fail(def.name, `components.${slot} must be a component.`)

  const strings = checkStrings(def.name, def.strings)

  return Object.freeze({
    name: def.name,
    inputs: Object.freeze({ ...def.inputs }),
    views: Object.freeze(views),
    tools: Object.freeze(tools),
    actions: Object.freeze(actions),
    badges: Object.freeze(badges),
    markers: Object.freeze(markers),
    commands: Object.freeze(commands),
    components: Object.freeze({ ...def.components }),
    strings,
    '~vandra': 'studio-plugin' as const,
  })
}

function checkTypes(plugin: string, kind: string, key: string, types: unknown) {
  if (types !== undefined && (!Array.isArray(types) || types.some((type) => typeof type !== 'string')))
    fail(plugin, `the ${kind} "${key}" lists its types as an array of type names.`)
}

const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other'])

function checkStrings(
  plugin: string,
  strings: unknown,
): Readonly<Record<string, Readonly<Record<string, StudioMessage>>>> {
  if (strings === undefined) return Object.freeze({})
  if (typeof strings !== 'object' || strings === null || Array.isArray(strings))
    fail(plugin, 'strings must be an object keyed by locale, such as { en: { ... } }.')
  const result: Record<string, Readonly<Record<string, StudioMessage>>> = {}
  for (const [tag, messages] of Object.entries(strings)) {
    let locale: string | undefined
    try {
      locale = Intl.getCanonicalLocales(tag)[0]
    } catch {}
    if (!locale)
      fail(plugin, `"${tag}" in strings is not a locale. Use a BCP 47 tag, such as "sv" or "pt-BR".`)
    if (typeof messages !== 'object' || messages === null || Array.isArray(messages))
      fail(plugin, `strings.${tag} must be an object of messages keyed by name.`)
    for (const [key, message] of Object.entries(messages)) {
      if (!key.startsWith(`${plugin}.`))
        fail(plugin, `the message "${key}" must start with the plugin's name, as "${plugin}.${key}".`)
      const isPlural =
        typeof message === 'object' &&
        message !== null &&
        typeof (message as { other?: unknown }).other === 'string' &&
        Object.entries(message).every(([form, text]) => PLURAL_FORMS.has(form) && typeof text === 'string')
      if (typeof message !== 'string' && !isPlural)
        fail(
          plugin,
          `strings.${tag}["${key}"] must be a string, or plural forms such as { one: "1 item", other: "{count} items" }.`,
        )
    }
    result[locale] = Object.freeze({ ...result[locale], ...(messages as Record<string, StudioMessage>) })
  }
  if (!result.en) fail(plugin, 'strings needs English (en), which every other locale falls back to.')
  return Object.freeze(result)
}
