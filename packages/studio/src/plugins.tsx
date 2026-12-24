/**
 * What Studio plugins add beside inputs: document views, tools, document
 * actions, header badges, palette commands and slot overrides, collected
 * once from the config and handed to the screens.
 *
 * A view is a tab under a document's title, beside Edit and History, at
 * `#/doc/<id>/view/<key>`. A tool is a screen of its own with a button on
 * the rail, at `#/tool/<key>`, and everything after that in the address is
 * the tool's own to use. The Studio draws both through `useDocumentViews`
 * and `useStudioTools`, which is also what a replacement `Rail` or
 * `DocumentViews` slot reads. An action is an entry in the open document's
 * actions menu that draws the plugin's own dialog, a badge is a few
 * words beside the document's state in its header, and a marker is a small
 * mark beside a field's label.
 *
 * Plugin components get what they need as props, so a plugin package does
 * not have to import `@vandracms/studio`.
 */
import type { FieldManifest, Path, SchemaManifest, StoreCapabilities, TypeManifest } from '@vandracms/core'
import { type Strings, useStrings } from '@vandracms/ui'
import { type ComponentType, createContext, type ReactNode, useContext, useMemo } from 'react'
import type { StudioApi } from './api.js'
import type { StudioConfig } from './define.js'

type Doc = Record<string, unknown>

/** The props of a document view's component. */
export interface DocumentViewProps {
  documentId: string
  /** The document's type from the schema manifest. */
  schemaType: TypeManifest
  /** The document as an editor sees it: the draft when there is one, else the published version. */
  document: Doc | null
  /** The published version, or null when it has never been published. */
  published: Doc | null
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  /** The operations the Studio uses, against the same server. */
  api: StudioApi
  /** Go to a Studio address, such as `/doc/<id>`. */
  navigate(route: string): void
  /** The Studio's strings, in its locale: `strings.t('<plugin>.<name>')` for the plugin's own messages. */
  strings: Strings
  /** Changes whenever the Studio wrote something or heard of a change, so a view that loads its own data loads it again. */
  version: number
}

/** The props of a tool's component. */
export interface ToolProps {
  /** The part of the address after `#/tool/<key>/`, for the tool's own screens. Empty at its start. */
  route: string
  /** Change that part of the address. */
  navigateTool(route: string): void
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  api: StudioApi
  /** Go to any Studio address, such as `/doc/<id>`. */
  navigate(route: string): void
  /** The Studio's strings, in its locale: `strings.t('<plugin>.<name>')` for the plugin's own messages. */
  strings: Strings
}

/** The props of a document action's component, drawn while the action is open. */
export interface DocumentActionProps {
  documentId: string
  schemaType: TypeManifest
  /** The document as an editor sees it, saved: the draft when there is one, else the published version. */
  document: Doc
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  api: StudioApi
  navigate(route: string): void
  strings: Strings
  /** Close the action without a change. */
  close(): void
  /**
   * Close the action after it changed something: the Studio reads the
   * document again, and shows `message` as a toast when there is one.
   */
  done(message?: string): void
}

/** The props of a header badge's component. It draws nothing when it has nothing to say. */
export interface DocumentBadgeProps {
  documentId: string
  schemaType: TypeManifest
  document: Doc
  api: StudioApi
  strings: Strings
  /** Changes whenever the Studio wrote something, so a badge that loads its own data loads it again. */
  version: number
}

/**
 * The props of a field marker's component, drawn beside the label of every
 * field the form draws in a saved document. It draws nothing when it has
 * nothing to say about the field.
 */
export interface FieldMarkerProps {
  documentId: string
  schemaType: TypeManifest
  /** The field's place in the document, with `{ _key }` for an item of a list. */
  path: Path
  field: FieldManifest
  /** The field's label, as the form shows it, for an accessible name such as "2 comments on Title". */
  label: string
  api: StudioApi
  /** Go to a Studio address, such as `/doc/<id>/view/<key>`. */
  navigate(route: string): void
  strings: Strings
  /** Changes whenever the Studio wrote something or heard of a change, so a marker that loads its own data loads it again. */
  version: number
}

export interface DocumentActionEntry {
  key: string
  title: string
  plugin: string
  component: ComponentType<DocumentActionProps>
  /** Without it the action is not offered; see `StudioActionDef.permission`. */
  permission?: string
  types?: readonly string[]
}

export interface DocumentBadgeEntry {
  key: string
  plugin: string
  component: ComponentType<DocumentBadgeProps>
  types?: readonly string[]
}

export interface FieldMarkerEntry {
  key: string
  plugin: string
  component: ComponentType<FieldMarkerProps>
  types?: readonly string[]
}

/**
 * What a plugin command's `run` is given. A document command also gets the
 * open document. What `run` returns may be a promise; if it throws or
 * rejects, the Studio shows the error in a toast.
 */
export interface StudioCommandContext {
  manifest: SchemaManifest
  capabilities: StoreCapabilities
  api: StudioApi
  /** Go to a Studio address, such as `/doc/<id>`. */
  navigate(route: string): void
  /** Show a short message in a toast. */
  notify(message: string, tone?: 'neutral' | 'ok' | 'warn' | 'danger'): void
  strings: Strings
  /** For a command with scope `document`: the open document's id. */
  documentId?: string
  /** For a command with scope `document`: its type from the schema manifest. */
  schemaType?: TypeManifest
  /** For a command with scope `document`: the document as an editor sees it, the draft when there is one. */
  document?: Doc
}

export interface CommandEntry {
  /** The key the plugin gave it. */
  key: string
  title: string
  plugin: string
  run(context: StudioCommandContext): unknown
  scope: 'global' | 'document'
  types?: readonly string[]
  permission?: string
  keywords?: readonly string[]
}

export interface DocumentViewEntry {
  /** The key in the address, `#/doc/<id>/view/<key>`. */
  key: string
  title: string
  /** The plugin that added it. */
  plugin: string
  component: ComponentType<DocumentViewProps>
  /** Only these types get the view. Every type when left out. */
  types?: readonly string[]
}

export interface ToolEntry {
  /** The key in the address, `#/tool/<key>`. */
  key: string
  title: string
  plugin: string
  component: ComponentType<ToolProps>
  icon?: ComponentType<Record<string, never>>
  /** The permission the tool needs. Without it the tool is not offered. */
  permission?: string
}

export interface PluginRegistry {
  views: readonly DocumentViewEntry[]
  tools: readonly ToolEntry[]
  actions: readonly DocumentActionEntry[]
  badges: readonly DocumentBadgeEntry[]
  markers: readonly FieldMarkerEntry[]
  commands: readonly CommandEntry[]
}

/**
 * The views and tools of every plugin, in plugin order. Two plugins with the
 * same key is an error, since one would hide the other's address.
 */
export function collectPlugins(config: StudioConfig | undefined): PluginRegistry {
  const views: DocumentViewEntry[] = []
  const tools: ToolEntry[] = []
  const actions: DocumentActionEntry[] = []
  const badges: DocumentBadgeEntry[] = []
  const markers: FieldMarkerEntry[] = []
  const commands: CommandEntry[] = []
  const owner = {
    view: new Map<string, string>(),
    tool: new Map<string, string>(),
    action: new Map<string, string>(),
    badge: new Map<string, string>(),
    marker: new Map<string, string>(),
  }
  const claim = (kind: keyof typeof owner, key: string, plugin: string) => {
    const taken = owner[kind].get(key)
    if (taken)
      throw new Error(
        `Studio plugins "${taken}" and "${plugin}" both add ${kind === 'action' ? 'an' : 'a'} ${kind} named "${key}". Each ${kind} needs its own name.`,
      )
    owner[kind].set(key, plugin)
  }
  for (const plugin of config?.plugins ?? []) {
    for (const [key, view] of Object.entries(plugin.views ?? {})) {
      claim('view', key, plugin.name)
      views.push({
        key,
        title: view.title,
        plugin: plugin.name,
        component: view.component,
        ...(view.types ? { types: view.types } : {}),
      })
    }
    for (const [key, tool] of Object.entries(plugin.tools ?? {})) {
      claim('tool', key, plugin.name)
      tools.push({
        key,
        title: tool.title,
        plugin: plugin.name,
        component: tool.component,
        ...(tool.icon ? { icon: tool.icon } : {}),
        ...(tool.permission ? { permission: tool.permission } : {}),
      })
    }
    for (const [key, action] of Object.entries(plugin.actions ?? {})) {
      claim('action', key, plugin.name)
      actions.push({
        key,
        title: action.title,
        plugin: plugin.name,
        component: action.component,
        ...(action.permission ? { permission: action.permission } : {}),
        ...(action.types ? { types: action.types } : {}),
      })
    }
    for (const [key, badge] of Object.entries(plugin.badges ?? {})) {
      claim('badge', key, plugin.name)
      badges.push({
        key,
        plugin: plugin.name,
        component: badge.component,
        ...(badge.types ? { types: badge.types } : {}),
      })
    }
    for (const [key, marker] of Object.entries(plugin.markers ?? {})) {
      claim('marker', key, plugin.name)
      markers.push({
        key,
        plugin: plugin.name,
        component: marker.component,
        ...(marker.types ? { types: marker.types } : {}),
      })
    }
    // A command's address in the palette carries the plugin's name, so two plugins never collide.
    for (const [key, command] of Object.entries(plugin.commands ?? {}))
      commands.push({
        key,
        title: command.title,
        plugin: plugin.name,
        run: command.run,
        scope: command.scope,
        ...(command.types ? { types: command.types } : {}),
        ...(command.permission ? { permission: command.permission } : {}),
        ...(command.keywords ? { keywords: command.keywords } : {}),
      })
  }
  return { views, tools, actions, badges, markers, commands }
}

const PluginContext = createContext<PluginRegistry>({
  views: [],
  tools: [],
  actions: [],
  badges: [],
  markers: [],
  commands: [],
})

export function PluginProvider({
  config,
  permissions,
  children,
}: {
  config: StudioConfig | undefined
  /** The permissions the person holds, from `system.permissions`. A tool or action needing another is left out. */
  permissions?: ReadonlySet<string>
  children?: ReactNode
}) {
  const all = useMemo(() => collectPlugins(config), [config])
  const registry = useMemo(
    () =>
      permissions
        ? {
            ...all,
            tools: all.tools.filter((tool) => !tool.permission || permissions.has(tool.permission)),
            actions: all.actions.filter((action) => !action.permission || permissions.has(action.permission)),
            commands: all.commands.filter(
              (command) => !command.permission || permissions.has(command.permission),
            ),
          }
        : all,
    [all, permissions],
  )
  return <PluginContext.Provider value={registry}>{children}</PluginContext.Provider>
}

/** A title that names one of the plugin's messages is shown translated. */
function useTitles<Entry extends { title: string }>(entries: readonly Entry[]): readonly Entry[] {
  const strings = useStrings()
  return useMemo(
    () =>
      entries.map((entry) =>
        strings.has(entry.title) ? { ...entry, title: strings.t(entry.title) } : entry,
      ),
    [entries, strings],
  )
}

/** The views a document of this type shows as tabs, after Edit and History. */
export function useDocumentViews(type: string): readonly DocumentViewEntry[] {
  const { views } = useContext(PluginContext)
  return useTitles(
    useMemo(() => views.filter((view) => !view.types || view.types.includes(type)), [views, type]),
  )
}

/** The tools plugins put on the rail, in plugin order. */
export function useStudioTools(): readonly ToolEntry[] {
  return useTitles(useContext(PluginContext).tools)
}

/**
 * The actions plugins add to a document of this type, in plugin order. A
 * permission the person does not hold has already left an action out; the
 * document's own answer from `system.permissions` is the editor's to apply.
 */
export function useDocumentActions(type: string): readonly DocumentActionEntry[] {
  const { actions } = useContext(PluginContext)
  return useTitles(
    useMemo(() => actions.filter((action) => !action.types || action.types.includes(type)), [actions, type]),
  )
}

/** The badges plugins add to the header of a document of this type, in plugin order. */
export function useDocumentBadges(type: string): readonly DocumentBadgeEntry[] {
  const { badges } = useContext(PluginContext)
  return useMemo(() => badges.filter((badge) => !badge.types || badge.types.includes(type)), [badges, type])
}

/**
 * The saved document whose form is drawn, for the markers beside its
 * fields. The editor leaves it out for a new document, a file, and while a
 * conflict is open, so no marker is drawn there.
 */
export interface MarkerTarget {
  documentId: string
  schemaType: TypeManifest
}

export const MarkerTargetContext = createContext<MarkerTarget | null>(null)

/** The markers plugins add beside the fields of a document of this type, in plugin order. */
export function useFieldMarkers(type: string): readonly FieldMarkerEntry[] {
  const { markers } = useContext(PluginContext)
  return useMemo(
    () => markers.filter((marker) => !marker.types || marker.types.includes(type)),
    [markers, type],
  )
}

/** The commands plugins add to the palette everywhere, in plugin order. */
export function useGlobalCommands(): readonly CommandEntry[] {
  const { commands } = useContext(PluginContext)
  return useTitles(useMemo(() => commands.filter((command) => command.scope === 'global'), [commands]))
}

/** The commands plugins add to the palette while a document of this type is open. */
export function useDocumentCommands(type: string): readonly CommandEntry[] {
  const { commands } = useContext(PluginContext)
  return useTitles(
    useMemo(
      () =>
        commands.filter(
          (command) => command.scope === 'document' && (!command.types || command.types.includes(type)),
        ),
      [commands, type],
    ),
  )
}

/**
 * Run a plugin command. A throw or a rejection becomes a toast that names
 * the command, so a broken plugin never takes the palette down with it.
 */
export function runPluginCommand(
  command: CommandEntry,
  context: StudioCommandContext,
  failed: (problem: string) => void,
): void {
  const fail = (error: unknown) => {
    console.error(`Studio plugin "${command.plugin}": the command "${command.key}" failed.`, error)
    failed(error instanceof Error ? error.message : String(error))
  }
  try {
    const result = command.run(context)
    if (result instanceof Promise) result.catch(fail)
  } catch (error) {
    fail(error)
  }
}
