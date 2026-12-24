/**
 * The parts of a list of blocks that are about the list rather than an
 * item: the "Add block" menu with its search, the insert points between
 * items, and dragging an item by its handle.
 */
import { cx, icons, matchCommand, Popover } from '@vandracms/ui'
import {
  type KeyboardEvent,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { useT } from '../strings/index.js'

export interface AddOption {
  /** The member's name in the schema, or `''` for a list of one kind. */
  name: string
  label: string
  /** The member's description, shown under its name and searched. */
  hint?: string
}

/**
 * The menu of kinds a list can take, with a search field at the top. One
 * menu for every list of blocks, however many kinds the schema has, so it
 * still works at fifteen.
 *
 * Keyboard: focus starts in the search field. Typing filters, Up and Down
 * move the marked kind (focus stays in the field, `aria-activedescendant`
 * follows), Enter adds it, Escape closes and returns focus to the trigger.
 */
export function AddMenu({
  trigger,
  options,
  onPick,
  open,
  onOpenChange,
}: {
  trigger: ReactElement
  options: AddOption[]
  onPick(name: string): void
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const t = useT()
  const [own, setOwn] = useState(false)
  const isOpen = open ?? own
  const setOpen = (next: boolean) => {
    setOwn(next)
    onOpenChange?.(next)
  }
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const shown = options.filter((option) =>
    matchCommand(
      { id: option.name, label: option.label, keywords: option.hint ? [option.hint] : [], run() {} },
      query,
    ),
  )
  const marked = Math.min(active, Math.max(shown.length - 1, 0))
  useEffect(() => {
    if (!isOpen) return
    setQuery('')
    setActive(0)
  }, [isOpen])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  })
  const pick = (option: AddOption | undefined) => {
    if (!option) return
    setOpen(false)
    onPick(option.name)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const last = Math.max(shown.length - 1, 0)
    if (event.key === 'ArrowDown') setActive(Math.min(marked + 1, last))
    else if (event.key === 'ArrowUp') setActive(Math.max(marked - 1, 0))
    else if (event.key === 'PageDown' || (event.key === 'End' && event.ctrlKey)) setActive(last)
    else if (event.key === 'PageUp' || (event.key === 'Home' && event.ctrlKey)) setActive(0)
    else if (event.key === 'Enter') pick(shown[marked])
    else return
    event.preventDefault()
  }
  return (
    <Popover
      trigger={trigger}
      open={isOpen}
      onOpenChange={setOpen}
      label={t('field.block.addMenu')}
      initialFocus={search}
      className="vs-add-menu"
    >
      <div className="vs-add-search">
        <icons.Search />
        <input
          ref={search}
          className="vs-add-input"
          role="combobox"
          aria-label={t('field.block.search')}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown.length ? `${listId}-${marked}` : undefined}
          placeholder={t('field.block.search')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
        />
      </div>
      <div className="vs-add-list" id={listId} role="listbox" aria-label={t('field.block.kinds')} ref={list}>
        {shown.length === 0 ? (
          <div className="vs-add-empty">{t('field.block.noMatch', { query })}</div>
        ) : null}
        {shown.map((option, index) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the search field handles the keyboard for every option
          // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the search field, which points here with aria-activedescendant
          <div
            key={option.name}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === marked}
            className="vs-add-option"
            onMouseMove={() => index !== marked && setActive(index)}
            onClick={() => pick(option)}
          >
            <span className="vs-add-option-label">{option.label}</span>
            {option.hint ? <span className="vs-add-option-hint">{option.hint}</span> : null}
          </div>
        ))}
      </div>
    </Popover>
  )
}

/**
 * Where a dragged item would land: `to` is its index among the others
 * once it is lifted out, which is what `moveToStep` takes.
 */
export interface DragState {
  key: string
  from: number
  to: number
}

/** The nearest ancestor that scrolls, for scrolling while an item is dragged near its edge. */
function scrollParent(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

/**
 * Dragging items of a list by their handles. The handle takes the pointer;
 * the place it would drop is worked out from the middles of the other
 * items, so items of any height work, and dropping where it started does
 * nothing. Escape while dragging puts it back.
 *
 * Dragging is a pointer shortcut. The keyboard has Alt + Up and Down on
 * the item, and a single pointer has Move up and Move down in its menu
 * (WCAG 2.5.7).
 */
export function useListDrag(
  list: RefObject<HTMLOListElement | null>,
  onDrop: (key: string, to: number) => void,
) {
  const [drag, setDrag] = useState<DragState | null>(null)
  const state = useRef<DragState | null>(null)
  const update = (next: DragState | null) => {
    state.current = next
    setDrag(next)
  }
  const start = (event: ReactPointerEvent<HTMLElement>, key: string, from: number) => {
    if (event.button !== 0) return
    const handle = event.currentTarget
    const ol = list.current
    if (!ol) return
    event.preventDefault()
    handle.setPointerCapture(event.pointerId)
    const scroller = scrollParent(ol)
    let pointerY = event.clientY
    let frame = 0
    const items = () => Array.from(ol.children).filter((child) => child.classList.contains('vs-item'))
    const place = () => {
      const current = state.current
      if (!current) return
      let to = 0
      items().forEach((item, index) => {
        if (index === current.from) return
        const box = item.getBoundingClientRect()
        if (pointerY > box.top + box.height / 2) to += 1
      })
      if (to !== current.to) update({ ...current, to })
    }
    // Near the top or bottom of the scrolling form, it scrolls, so an item can travel far.
    const tick = () => {
      frame = 0
      if (!scroller || !state.current) return
      const box = scroller.getBoundingClientRect()
      const edge = 48
      const speed =
        pointerY < box.top + edge
          ? -Math.ceil((box.top + edge - pointerY) / 4)
          : pointerY > box.bottom - edge
            ? Math.ceil((pointerY - (box.bottom - edge)) / 4)
            : 0
      if (speed === 0) return
      scroller.scrollTop += speed
      place()
      frame = requestAnimationFrame(tick)
    }
    const move = (moved: PointerEvent) => {
      pointerY = moved.clientY
      place()
      if (!frame) frame = requestAnimationFrame(tick)
    }
    const stop = (drop: boolean) => {
      const current = state.current
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onEscape, true)
      if (frame) cancelAnimationFrame(frame)
      update(null)
      if (drop && current && current.to !== current.from) onDrop(current.key, current.to)
    }
    const up = () => stop(true)
    const cancel = () => stop(false)
    const onEscape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopPropagation()
      stop(false)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', onEscape, true)
    update({ key, from, to: from })
  }
  return { drag, start }
}

/**
 * Where the drop line shows for the item at `index`, while `drag` is on:
 * before it, after it (only the last item), or nowhere.
 */
export function dropMark(
  drag: DragState | null,
  index: number,
  count: number,
): 'before' | 'after' | undefined {
  if (!drag || drag.to === drag.from) return undefined
  // `to` counts the others; in the list as drawn, the line goes before this index.
  const at = drag.to < drag.from ? drag.to : drag.to + 1
  if (at === index) return 'before'
  if (at === count && index === count - 1) return 'after'
  return undefined
}

/** The grip an item is dragged by. Pointer only: the keyboard and the item's menu move it too. */
export function DragHandle({
  onPointerDown,
  active,
}: {
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void
  active: boolean
}) {
  const t = useT()
  return (
    <span
      className={cx('vs-item-handle', active && 'vs-item-handle-active')}
      title={t('field.block.drag')}
      aria-hidden="true"
      onPointerDown={onPointerDown}
    >
      <icons.Grip />
    </span>
  )
}
