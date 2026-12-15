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
 * The Studio draws `Shell` and `Login` through their slots today. The other
 * names are reserved, so a project can rely on them, and each starts to be
 * drawn through its slot as the M3 screens land (stream D settles their props).
 */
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

/** Props of a slot whose props are not settled yet. */
export interface PendingSlotProps {
  children?: ReactNode
  [prop: string]: unknown
}

/** The props each slot's component receives, not counting `Default`. */
export interface StudioSlotProps {
  /** Everything after sign-in: header, navigation and the current screen. */
  Shell: { title: string; route: string }
  /** The sign-in screen when nobody is signed in and the server lists logins. */
  Login: { title: string; logins: Array<{ label: string; start: string }>; signIn: SignInWatch }
  Rail: PendingSlotProps
  TypeList: PendingSlotProps
  DocumentList: PendingSlotProps
  DocumentListItem: PendingSlotProps
  DocumentHeader: PendingSlotProps
  DocumentViews: PendingSlotProps
  DocumentActions: PendingSlotProps
  Form: PendingSlotProps
  FieldWrapper: PendingSlotProps
  FieldLabel: PendingSlotProps
  BlockItem: PendingSlotProps
  EmptyState: PendingSlotProps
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
