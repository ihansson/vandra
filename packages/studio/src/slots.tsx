/**
 * Named slots: the parts of the Studio a project can replace with its own
 * component through `defineStudio({ components })`. An override gets the
 * slot's props plus `Default`, the Studio's own component, so it can wrap
 * the default rather than rebuild it:
 *
 *   defineStudio({
 *     components: {
 *       Login: ({ Default, ...props }) => <Brand><Default {...props} /></Brand>,
 *     },
 *   })
 *
 * Every slot is drawn through its slot. `FieldWrapper`, `FieldLabel` and
 * `BlockItem` are drawn for the Studio's own inputs; a custom input
 * registered for a field type draws its own frame.
 */
import type { FieldManifest, Path, TypeManifest, ValidationIssue } from '@vandracms/core'
import { type ComponentType, createContext, type ReactNode, useContext } from 'react'
import type { SignInWatch } from './auth.js'

export const SLOT_NAMES = [
  'Shell',
  'Rail',
  'TypeList',
  'DocumentList',
  'DocumentListItem',
  'DocumentHeader',
  'DocumentViews',
  'DocumentActions',
  'Form',
  'FieldWrapper',
  'FieldLabel',
  'BlockItem',
  'Login',
  'EmptyState',
] as const

export type SlotName = (typeof SLOT_NAMES)[number]

/** One entry on the rail: a tool such as Content or Media, or a plugin's tool. */
export interface RailItem {
  /** Stable name, such as `content`, `media`, `drafts` or a plugin tool's name. */
  name: string
  label: string
  href: string
  icon: ComponentType<{ size?: number }>
  /** A number on the icon, such as how many drafts are unpublished. */
  count?: number
  current: boolean
}

/** One tab of the document views row. */
export interface DocumentViewItem {
  /** `edit`, `history`, `used-by`, `problems`, or `view/<name>` for a plugin's view. */
  value: string
  label: string
  count?: number
  /** `danger` for a count of problems, drawn red as every problem count is. */
  countTone?: 'neutral' | 'danger'
  /** Names the count for assistive tech, such as "2 problems". */
  countLabel?: string
  hidden?: boolean
}

/** One action on the open document. */
export interface DocumentAction {
  /** Stable, such as `publish`, `unpublish`, `discard`, `delete`, `translate:de`. */
  id: string
  label: string
  run(): void
  disabled?: boolean
  /** The document's main action, drawn as the primary button. At most one. */
  primary?: boolean
  danger?: boolean
  /** Its keyboard shortcut as shown, such as `⌘⌥P`, in the button's tooltip, the menu and the palette. */
  shortcut?: string
}

/** What the document header says about the open document. */
export interface DocumentHeaderState {
  /** `new` before the first save; `live` on a store without drafts; `file` for an uploaded file, which has no publish state of its own. */
  status: 'new' | 'draft' | 'changed' | 'published' | 'live' | 'file'
  /** The words for `status`, such as "Published, with unpublished changes". */
  statusText: string
  /** Such as "Saved", "Saving…" or "Not saved". */
  saveText: string
  saveFailed: boolean
  /** Everything is saved, so the header can say how long ago the document last changed. */
  saved?: boolean
  /**
   * Others who changed the document in the last two minutes, most recent
   * first, so the header can say "Ben is also editing". Learned from their
   * writes: someone only reading is not here.
   */
  editors?: DocumentEditorPresence[]
}

/** Someone else editing the open document, as the header shows them. */
export interface DocumentEditorPresence {
  id: string
  /** Their name, from `actors.resolve`, or the id when nothing answers for it. */
  name: string
  avatarUrl?: string
  /** When they last changed the document, as an ISO time. */
  at: string
}

type Doc = Record<string, unknown> & { _id: string; _type: string }

/** One section of the form: a `studio.groups` entry, or the fields in no group. */
export interface FormSection {
  /** The group's name, or `ungrouped` for the fields in no group. */
  name: string
  /** Left out for the one section of a type without groups. */
  title?: string
  description?: string
  /** Top-level field names, in order. */
  fields: string[]
  /** The `collapsed` hint: start the section closed. The editor can open it. */
  collapsed?: boolean
  /** How many problems the section's fields have. */
  problems: number
  /** The section's inputs, already drawn. */
  content: ReactNode
}

/** What can be done to one item of a block list. Left out where the list is read-only. */
export interface BlockItemActions {
  /** Left out on the first item. */
  moveUp?: () => void
  /** Left out on the last item. */
  moveDown?: () => void
  /** Adds an item right before this one; for a list of several kinds, opens the "Add block" menu there first. */
  addAbove(): void
  /** Adds an item right after this one, the same way. */
  addBelow(): void
  duplicate(): void
  remove(): void
}

/** Dragging one item of a block list. */
export interface BlockItemDrag {
  /** The grip to drag the item by, already wired. Pointer only: the keyboard has Alt + arrows. */
  handle: ReactNode
  /** Set on the item being dragged. */
  dragging: boolean
  /** Where the drop line shows on this item while another one is dragged. */
  drop?: 'before' | 'after'
}

/** The props each slot's component receives, not counting `Default`. */
export interface StudioSlotProps {
  /** Everything after sign-in: rail, panes and the current screen. */
  Shell: { title: string; route: string }
  /** The sign-in screen when nobody is signed in and the server lists logins. */
  Login: {
    title: string
    logins: Array<{ label: string; start: string }>
    signIn: SignInWatch
    /** The theme's brand logo, when it has one. */
    logo?: string
  }
  /** The column of tools on the left. An override can add, drop or reorder `items` and draw `Default`. */
  Rail: { title: string; items: RailItem[] }
  /** The first pane: the document types, in schema order. */
  TypeList: { types: TypeManifest[]; current?: string }
  /** The second pane: the documents of one type. `selected` is the open document's id. */
  DocumentList: { type: TypeManifest; selected?: string }
  /**
   * One row of the document list. `state` is left out on a store without
   * drafts, and for files. For a type localised per document a row is one
   * document in every language: `document` is the version in the default
   * language (else the first listed), `translations` every version listed.
   */
  DocumentListItem: {
    document: Doc
    type: TypeManifest
    state?: 'draft' | 'changed' | 'published'
    selected: boolean
    href: string
    /** The language versions of the document in this row, in the schema's order of locales. */
    translations?: Doc[]
    /**
     * For a type with an image field: the file it shows, as stored (with its
     * tiny preview), or `null` when the document has none. Left out for a
     * type with no image field.
     */
    thumbnail?: Doc | null
  }
  /** The top of the open document: back control, type, title, state and the actions. */
  DocumentHeader: {
    document: Doc
    type: TypeManifest
    title: string
    state: DocumentHeaderState
    /** Set when this document was opened from inside another one. */
    back?: { label: string; onBack(): void }
    /** The `DocumentActions` slot, already drawn. */
    actions: ReactNode
    /** Plugins' badges, already drawn, for beside the state. Empty when there are none. */
    badges?: ReactNode
  }
  /** The row of view tabs under the document title. */
  DocumentViews: { views: DocumentViewItem[]; current: string; onChange(value: string): void }
  /** The document's actions: the primary one as a button, the rest in a menu. */
  DocumentActions: { document: Doc; type: TypeManifest; actions: DocumentAction[] }
  /** What a region shows when it has nothing yet. */
  EmptyState: { title: string; children?: ReactNode; action?: ReactNode }
  /** The Edit view's form: its sections in order. An override can draw them as tabs, or reorder them. */
  Form: { document: Doc; type: TypeManifest; sections: FormSection[]; readOnly: boolean }
  /**
   * The frame around one built-in input: label, help, the input and its
   * problems. `group` is set for an input made of several controls (an
   * object, a list, a reference, rich text), which is a labelled group
   * rather than a labelled control.
   */
  FieldWrapper: {
    name: string
    path: Path
    field: FieldManifest
    /** The `FieldLabel` slot, already drawn. */
    label: ReactNode
    issues: ValidationIssue[]
    group: boolean
    /** Set while the form cannot be edited, for controls that have no read-only state of their own. */
    disabled: boolean
    /** Plugins' markers for the field, already drawn, for beside the label. Left out when there are none. */
    markers?: ReactNode
    children: ReactNode
  }
  /** The words of a field's label. The required mark is drawn by `FieldWrapper`. */
  FieldLabel: { name: string; path: Path; field: FieldManifest; label: string }
  /** One item of a block list: its head (kind, summary, problems, actions) and, when open, its fields. */
  BlockItem: {
    item: Record<string, unknown> & { _key: string }
    index: number
    count: number
    path: Path
    /** Such as "Quote", "Item" or "Reference". */
    kind: string
    summary: string
    problems: number
    open: boolean
    /** Left out for items that are always open, such as references. */
    onToggle?: () => void
    actions?: BlockItemActions
    /** Left out while the form is read-only and on a list of one item. */
    drag?: BlockItemDrag
    /** The insert point drawn in the gap above the item, already wired. Left out while read-only. */
    insert?: ReactNode
    /** The item's inputs, drawn only while it is open. */
    children?: ReactNode
  }
}

/** A replacement for one slot: the slot's props, and the Studio's own component as `Default`. */
export type SlotOverride<Name extends SlotName> = ComponentType<
  StudioSlotProps[Name] & { Default: ComponentType<StudioSlotProps[Name]> }
>

export type StudioComponents = { [Name in SlotName]?: SlotOverride<Name> }

/** Throws on a name that is not a slot, which is most often a typo in a project's config. */
export function checkComponents(
  components: Record<string, unknown> | undefined,
  from = 'defineStudio',
): void {
  for (const [name, component] of Object.entries(components ?? {})) {
    if (!(SLOT_NAMES as readonly string[]).includes(name))
      throw new Error(`${from}: "${name}" is not a Studio slot. The slots are ${SLOT_NAMES.join(', ')}.`)
    if (typeof component !== 'function' && (typeof component !== 'object' || component === null))
      throw new Error(`${from}: components.${name} must be a React component.`)
  }
}

const SlotContext = createContext<StudioComponents>({})

export const SlotProvider = SlotContext.Provider

/**
 * Draws a slot: the project's override when there is one, with the default
 * passed in, or else the default itself.
 */
export function Slot<Name extends SlotName>({
  name,
  Default,
  props,
}: {
  name: Name
  Default: ComponentType<StudioSlotProps[Name]>
  props: StudioSlotProps[Name]
}) {
  const Override = useContext(SlotContext)[name] as ComponentType<Record<string, unknown>> | undefined
  if (!Override) return <Default {...props} />
  return <Override {...(props as Record<string, unknown>)} Default={Default} />
}
