/**
 * What Studio plugins add beside inputs: document views, tools, document
 * actions, header badges and slot overrides, collected once from the config
 * and handed to the screens.
 *
 * A view is a tab under a document's title, beside Edit and History, at
 * `#/doc/<id>/view/<key>`. A tool is a screen of its own with a button on
 * the rail, at `#/tool/<key>`, and everything after that in the address is
 * the tool's own to use. The Studio draws both through `useDocumentViews`
 * and `useStudioTools`, which is also what a replacement `Rail` or
 * `DocumentViews` slot reads. An action is an entry in the open document's
 * actions menu that draws the plugin's own dialog, and a badge is a few
 * words beside the document's state in its header.
 *
 * Plugin components get what they need as props, so a plugin package does
 * not have to import `@vandra/studio`.
 */
import type { SchemaManifest, StoreCapabilities, TypeManifest } from '@vandra/core'
import { type Strings, useStrings } from '@vandra/ui'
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
  const owner = {
    view: new Map<string, string>(),
    tool: new Map<string, string>(),
    action: new Map<string, string>(),
    badge: new Map<string, string>(),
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
  }
  return { views, tools, actions, badges }
}

const PluginContext = createContext<PluginRegistry>({ views: [], tools: [], actions: [], badges: [] })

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
