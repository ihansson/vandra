/**
 * Overlays: tooltip, menu, popover, dialog, toast and the command palette.
 * Focus handling, dismissal and ARIA come from Base UI (`@base-ui/react`,
 * MIT, pinned exactly); this file is the only one that imports it for
 * overlays, so the library can be replaced behind these components. Every
 * overlay portals into the nearest `.vs-root`, so it carries its tokens.
 */
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import { Popover as BasePopover } from '@base-ui/react/popover'
import { Toast as BaseToast } from '@base-ui/react/toast'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type IconComponent, icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { usePortalContainer } from '../theme/provider.js'

type Side = 'top' | 'bottom' | 'left' | 'right'
type Align = 'start' | 'center' | 'end'

export interface TooltipProps {
  /** The element the tooltip describes. It must accept a ref and focus. */
  children: ReactElement
  content: ReactNode
  shortcut?: string
  side?: Side
}

/**
 * A short label shown on hover and on keyboard focus, after a short delay.
 * It is the trigger's description, never the only place information lives.
 *
 * Keyboard: shows when the trigger is focused, hides on Escape and on blur.
 */
export function Tooltip({ children, content, shortcut, side = 'top' }: TooltipProps) {
  const container = usePortalContainer()
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger delay={500} render={children} />
      <BaseTooltip.Portal container={container}>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="vs-positioner">
          <BaseTooltip.Popup className="vs-tooltip">
            {content}
            {shortcut ? <kbd className="vs-kbd vs-kbd-inverse">{shortcut}</kbd> : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  )
}

/** Wrap a screen in this so that moving between tooltips shows the next at once. */
export function TooltipGroup({ children }: { children: ReactNode }) {
  return <BaseTooltip.Provider delay={500}>{children}</BaseTooltip.Provider>
}

export type MenuEntry =
  | {
      kind?: 'item'
      label: ReactNode
      onSelect: () => void
      icon?: IconComponent
      shortcut?: string
      disabled?: boolean
      danger?: boolean
    }
  | { kind: 'separator' }
  | { kind: 'group'; label: string; items: MenuEntry[] }
  /** Text at the top of a menu that is not an action, such as who is signed in. */
  | { kind: 'header'; label: string; description?: string }

export interface MenuProps {
  /** The button that opens the menu, usually a `Button` or `IconButton`. */
  trigger: ReactElement
  items: MenuEntry[]
  side?: Side
  align?: Align
}

/**
 * A menu of actions.
 *
 * Keyboard: Enter, Space or Down on the trigger opens it with the first
 * item focused (Up: the last). Up and Down move, Home and End jump, typing
 * a letter moves to the next item starting with it, Enter or Space runs the
 * item, Escape or Tab closes and returns focus to the trigger.
 */
export function Menu({ trigger, items, side = 'bottom', align = 'end' }: MenuProps) {
  const container = usePortalContainer()
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal container={container}>
        <BaseMenu.Positioner side={side} align={align} sideOffset={4} className="vs-positioner">
          <BaseMenu.Popup className="vs-popup vs-menu">
            {renderEntries(items, hasIcons(items))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}

/** Whether any item has an icon. Only then does every item keep room for one, so the words line up. */
function hasIcons(entries: MenuEntry[]): boolean {
  return entries.some((entry) => {
    if (entry.kind === 'group') return hasIcons(entry.items)
    if (entry.kind === 'separator' || entry.kind === 'header') return false
    return entry.icon !== undefined
  })
}

function renderEntries(entries: MenuEntry[], icons_: boolean): ReactNode {
  return entries.map((entry, index) => {
    if (entry.kind === 'separator')
      // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity, and entries are not reordered
      return <BaseMenu.Separator key={`s${index}`} className="vs-menu-separator" />
    if (entry.kind === 'header')
      return (
        <BaseMenu.Group key={`h${entry.label}`}>
          <BaseMenu.GroupLabel className="vs-menu-header">
            <span className="vs-menu-header-title">{entry.label}</span>
            {entry.description ? <span className="vs-menu-header-note">{entry.description}</span> : null}
          </BaseMenu.GroupLabel>
        </BaseMenu.Group>
      )
    if (entry.kind === 'group')
      return (
        <BaseMenu.Group key={`g${entry.label}`}>
          <BaseMenu.GroupLabel className="vs-menu-label">{entry.label}</BaseMenu.GroupLabel>
          {renderEntries(entry.items, icons_)}
        </BaseMenu.Group>
      )
    const Glyph = entry.icon
    return (
      <BaseMenu.Item
        // biome-ignore lint/suspicious/noArrayIndexKey: menu entries have no other identity and do not reorder while open
        key={index}
        className={entry.danger ? 'vs-menu-item vs-menu-item-danger' : 'vs-menu-item'}
        disabled={entry.disabled}
        onClick={entry.onSelect}
      >
        {icons_ ? <span className="vs-menu-icon">{Glyph ? <Glyph /> : null}</span> : null}
        <span className="vs-menu-text">{entry.label}</span>
        {entry.shortcut ? <kbd className="vs-kbd">{entry.shortcut}</kbd> : null}
      </BaseMenu.Item>
    )
  })
}

export interface PopoverProps {
  trigger: ReactElement
  children: ReactNode
  title?: ReactNode
  side?: Side
  align?: Align
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Names the popover when it has no `title`. */
  label?: string
  /** What takes focus when it opens. By default, the first thing that can. */
  initialFocus?: RefObject<HTMLElement | null>
  className?: string
}

/**
 * Content anchored to a trigger that is not a menu: a filter form, a
 * colour picker.
 *
 * Keyboard: the trigger opens it and focus moves into it; Tab cycles
 * inside, Escape closes and returns focus to the trigger.
 */
export function Popover({
  trigger,
  children,
  title,
  side = 'bottom',
  align = 'start',
  open,
  onOpenChange,
  label,
  initialFocus,
  className,
}: PopoverProps) {
  const container = usePortalContainer()
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal container={container}>
        <BasePopover.Positioner side={side} align={align} sideOffset={4} className="vs-positioner">
          <BasePopover.Popup
            className={className ? `vs-popup vs-popover ${className}` : 'vs-popup vs-popover'}
            aria-label={title ? undefined : label}
            {...(initialFocus ? { initialFocus } : {})}
          >
            {title ? <BasePopover.Title className="vs-popover-title">{title}</BasePopover.Title> : null}
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}

export interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  /** Buttons along the bottom. The first focusable element inside gets focus when it opens. */
  actions?: ReactNode
  size?: 'sm' | 'md' | 'lg'
}

/**
 * A modal dialog with a title, which names it.
 *
 * Keyboard: focus moves into it on open and is trapped there; Escape
 * closes it, and focus returns to what opened it.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  actions,
  size = 'md',
}: DialogProps) {
  const container = usePortalContainer()
  const { t } = useStrings()
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BaseDialog.Portal container={container}>
        <BaseDialog.Backdrop className="vs-backdrop" />
        <BaseDialog.Popup className={`vs-popup vs-dialog vs-dialog-${size}`}>
          <header className="vs-dialog-head">
            <BaseDialog.Title className="vs-dialog-title">{title}</BaseDialog.Title>
            <BaseDialog.Close className="vs-btn vs-btn-quiet vs-icon-btn" aria-label={t('ui.close')}>
              <icons.Close />
            </BaseDialog.Close>
          </header>
          {description ? (
            <BaseDialog.Description className="vs-dialog-description">{description}</BaseDialog.Description>
          ) : null}
          {children ? <div className="vs-dialog-body">{children}</div> : null}
          {actions ? <footer className="vs-dialog-actions">{actions}</footer> : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

export type ToastTone = 'neutral' | 'ok' | 'warn' | 'danger'
export interface ToastOptions {
  title: ReactNode
  description?: ReactNode
  tone?: ToastTone
  /** Milliseconds before it goes. 0 keeps it until dismissed. Danger toasts stay by default. */
  timeout?: number
}

/**
 * Toasts report the result of an action ("Published", "Restored as a
 * draft"). Put one `ToastRegion` near the top of the app; `useToast` adds.
 * Toasts are announced politely (danger ones assertively), pause while
 * hovered or focused, and never carry the only copy of information.
 *
 * Keyboard: F6 moves focus to the toast region; Escape dismisses the
 * focused toast; its close button is reachable with Tab.
 */
export function ToastRegion({ children }: { children?: ReactNode }) {
  const { t } = useStrings()
  // The viewport is fixed to the window already, so it stays in place in the tree, inside `.vs-root`, and keeps the tokens.
  return (
    <BaseToast.Provider>
      {children}
      <BaseToast.Viewport className="vs-toasts" aria-label={t('ui.notifications')}>
        <ToastList />
      </BaseToast.Viewport>
    </BaseToast.Provider>
  )
}

const TOAST_ICON: Record<ToastTone, IconComponent> = {
  neutral: icons.Info,
  ok: icons.Success,
  warn: icons.Warning,
  danger: icons.Error,
}

function ToastList() {
  const { t } = useStrings()
  const { toasts } = BaseToast.useToastManager()
  return toasts.map((toast) => {
    const tone = (toast.type as ToastTone | undefined) ?? 'neutral'
    const Glyph = TOAST_ICON[tone]
    return (
      <BaseToast.Root key={toast.id} toast={toast} className={`vs-toast vs-toast-${tone}`}>
        <Glyph />
        <div className="vs-toast-body">
          <BaseToast.Title className="vs-toast-title" />
          <BaseToast.Description className="vs-toast-text" />
        </div>
        <BaseToast.Close className="vs-btn vs-btn-quiet vs-icon-btn vs-btn-sm" aria-label={t('ui.dismiss')}>
          <icons.Close />
        </BaseToast.Close>
      </BaseToast.Root>
    )
  })
}

/** Adds a toast. Needs a `ToastRegion` above. */
export function useToast(): (options: ToastOptions) => string {
  const manager = BaseToast.useToastManager()
  return useCallback(
    ({ title, description, tone = 'neutral', timeout }: ToastOptions) =>
      manager.add({
        title,
        description,
        type: tone,
        timeout: timeout ?? (tone === 'danger' ? 0 : 5000),
        priority: tone === 'danger' ? 'high' : 'low',
      }),
    [manager],
  )
}

export interface Command {
  id: string
  label: string
  /** Shown to the right, such as the type of a document. */
  hint?: string
  group?: string
  keywords?: string[]
  shortcut?: string
  icon?: IconComponent
  run: () => void
}

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  commands: Command[]
  placeholder?: string
  /** Commands to show before anything is typed, such as recently opened documents. */
  initial?: Command[]
  /** Called as the query changes, to add results that need a search (documents). */
  onQueryChange?: (query: string) => void
}

/** Every word of the query must start a word of the label, hint or keywords. */
export function matchCommand(command: Command, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const haystack = [command.label, command.hint ?? '', command.group ?? '', ...(command.keywords ?? [])]
    .join(' ')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
  return words.every((word) => haystack.some((part) => part.startsWith(word)))
}

/**
 * The command palette: one search over every registered action. Open it
 * with `useCommandShortcut` (Cmd or Ctrl + K).
 *
 * Keyboard: typing filters; Up and Down move the highlighted result (focus
 * stays in the search field, `aria-activedescendant` follows); Enter runs
 * it and closes; Escape closes and returns focus to where it was.
 */
export function CommandPalette({
  open,
  onOpenChange,
  commands,
  placeholder,
  initial,
  onQueryChange,
}: CommandPaletteProps) {
  const container = usePortalContainer()
  const { t } = useStrings()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const results = useMemo(
    () =>
      query.trim() === '' && initial ? initial : commands.filter((command) => matchCommand(command, query)),
    [commands, initial, query],
  )
  useEffect(() => {
    if (!open) {
      setQuery('')
      setActive(0)
    }
  }, [open])
  const inputRef = useRef<HTMLInputElement>(null)
  // Left to itself the dialog moves focus a frame after it opens, and letters
  // typed in that frame go to whatever had focus before. It asks this once it
  // has noted where focus returns to, so the search can take focus right then.
  const focusSearch = () => {
    inputRef.current?.focus()
    return inputRef.current
  }
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const run = (command: Command | undefined) => {
    if (!command) return
    onOpenChange(false)
    command.run()
  }
  const groups: { name: string; items: { command: Command; index: number }[] }[] = []
  results.forEach((command, index) => {
    const name = command.group ?? ''
    let group = groups.find((g) => g.name === name)
    if (!group) {
      group = { name, items: [] }
      groups.push(group)
    }
    group.items.push({ command, index })
  })

  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BaseDialog.Portal container={container}>
        <BaseDialog.Backdrop className="vs-backdrop" />
        <BaseDialog.Popup
          className="vs-popup vs-palette"
          aria-label={t('ui.palette')}
          initialFocus={focusSearch}
        >
          <div className="vs-palette-search">
            <icons.Search />
            <input
              ref={inputRef}
              className="vs-palette-input"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={results.length ? `${listId}-${active}` : undefined}
              placeholder={placeholder ?? t('ui.palette.placeholder')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
                onQueryChange?.(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') setActive((i) => Math.min(results.length - 1, i + 1))
                else if (event.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1))
                else if (event.key === 'Home' && event.ctrlKey) setActive(0)
                else if (event.key === 'End' && event.ctrlKey) setActive(results.length - 1)
                else if (event.key === 'Enter') run(results[active])
                else return
                event.preventDefault()
              }}
            />
          </div>
          <div
            className="vs-palette-list"
            id={listId}
            role="listbox"
            aria-label={t('ui.palette.results')}
            ref={listRef}
          >
            {results.length === 0 ? (
              <div className="vs-palette-empty">{t('ui.palette.empty', { query })}</div>
            ) : null}
            {groups.map((group) => (
              <Fragment key={group.name}>
                {group.name ? (
                  <div className="vs-palette-group" role="presentation">
                    {group.name}
                  </div>
                ) : null}
                {group.items.map(({ command, index }) => {
                  const Glyph = command.icon
                  return (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keyboard for every option
                    // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the search field, which points here with aria-activedescendant
                    <div
                      key={command.id}
                      id={`${listId}-${index}`}
                      data-index={index}
                      role="option"
                      aria-selected={index === active}
                      className="vs-palette-item"
                      onMouseMove={() => setActive(index)}
                      onClick={() => run(command)}
                    >
                      <span className="vs-menu-icon">{Glyph ? <Glyph /> : null}</span>
                      <span className="vs-menu-text">{command.label}</span>
                      {command.hint ? <span className="vs-palette-hint">{command.hint}</span> : null}
                      {command.shortcut ? <kbd className="vs-kbd">{command.shortcut}</kbd> : null}
                    </div>
                  )
                })}
              </Fragment>
            ))}
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

/** Opens the palette on Cmd+K (Mac) or Ctrl+K (elsewhere), anywhere in the page. */
export function useCommandShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}
