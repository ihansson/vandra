/**
 * Layout with behaviour: the resizable pane group, quiet tabs, a scroll
 * area and a tree.
 */
import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area'
import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { type IconComponent, icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { Count, cx } from './basic.js'

export interface TabItem {
  value: string
  label: ReactNode
  /** A number after the label, such as how many documents use this one. */
  count?: number
  /** `danger` when the count is of problems. */
  countTone?: 'neutral' | 'danger'
  /** Names the count for assistive tech, such as "2 problems". */
  countLabel?: string
  /** Leave the tab out (Problems shows only when there are any). */
  hidden?: boolean
  disabled?: boolean
}

export interface TabsProps {
  value: string
  onChange: (value: string) => void
  items: TabItem[]
  /** The panel for each tab. When left out, the tabs are a switcher and the caller draws the content. */
  children?: (value: string) => ReactNode
  label: string
  className?: string
}

/**
 * Quiet text tabs with an underline under the current one, and an optional
 * count. The Studio's document views (Edit, History, Used by, Problems)
 * are these.
 *
 * Keyboard: the tab list is one Tab stop. Left and Right move between tabs
 * and choose them, Home and End go to the first and last; Tab moves on to
 * the panel.
 */
export function Tabs({ value, onChange, items, children, label, className }: TabsProps) {
  const visible = items.filter((item) => !item.hidden)
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => onChange(String(next))}
      className={cx('vs-tabs', className)}
    >
      <BaseTabs.List className="vs-tab-list" aria-label={label} activateOnFocus>
        {visible.map((item) => (
          <BaseTabs.Tab key={item.value} value={item.value} disabled={item.disabled} className="vs-tab">
            {item.label}
            {item.count !== undefined ? (
              <Count tone={item.countTone ?? 'neutral'} aria-label={item.countLabel} className="vs-tab-count">
                {item.count}
              </Count>
            ) : null}
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      {children
        ? visible.map((item) => (
            <BaseTabs.Panel key={item.value} value={item.value} className="vs-tab-panel">
              {item.value === value ? children(item.value) : null}
            </BaseTabs.Panel>
          ))
        : null}
    </BaseTabs.Root>
  )
}

export interface SidePane {
  id: string
  label: string
  content: ReactNode
  /** Starting width in px. */
  size?: number
  min?: number
  max?: number
}

export interface PaneGroupProps {
  /** Panes on the left, in order, such as types and documents. Each resizes and collapses. */
  side: SidePane[]
  /** The main region, such as the document. */
  children: ReactNode
  /** A second main region, such as the preview. Shown beside the main one while given. */
  split?: ReactNode
  /** Where sizes and collapsed panes are remembered. Leave out to remember nothing. */
  storageKey?: string
  className?: string
}

interface PaneLayout {
  sizes: Record<string, number>
  collapsed: string[]
  split: number
}

function loadLayout(key: string | undefined): Partial<PaneLayout> {
  if (!key || typeof window === 'undefined') return {}
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? '{}') as Partial<PaneLayout>
  } catch {
    return {}
  }
}

/**
 * Side panes and a main region, left to right, as the Studio lays out
 * types, documents and the document. Each side pane resizes by dragging
 * its edge and collapses to nothing; sizes are remembered per browser.
 * `split` adds a second main region (the preview) that shares the main
 * width while it is on.
 *
 * Keyboard: each edge is a focusable separator. Left and Right resize it
 * by 16 px (Shift: 64 px), Enter collapses or restores the pane, Home and
 * End go to its minimum and maximum.
 */
export function PaneGroup({ side, children, split, storageKey, className }: PaneGroupProps) {
  const { t } = useStrings()
  const [layout, setLayout] = useState<PaneLayout>(() => {
    const stored = loadLayout(storageKey)
    return {
      sizes: Object.fromEntries(side.map((pane) => [pane.id, stored.sizes?.[pane.id] ?? pane.size ?? 240])),
      collapsed: stored.collapsed ?? [],
      split: stored.split ?? 0.5,
    }
  })
  useEffect(() => {
    if (storageKey) window.localStorage.setItem(storageKey, JSON.stringify(layout))
  }, [layout, storageKey])

  const resize = useCallback((pane: SidePane, next: number) => {
    const size = Math.round(Math.min(pane.max ?? 480, Math.max(pane.min ?? 140, next)))
    setLayout((current) => ({
      ...current,
      sizes: { ...current.sizes, [pane.id]: size },
      collapsed: current.collapsed.filter((id) => id !== pane.id),
    }))
  }, [])
  const toggle = useCallback((id: string) => {
    setLayout((current) => ({
      ...current,
      collapsed: current.collapsed.includes(id)
        ? current.collapsed.filter((c) => c !== id)
        : [...current.collapsed, id],
    }))
  }, [])

  const mainRef = useRef<HTMLDivElement>(null)
  return (
    <div className={cx('vs-pane-group', className)}>
      {side.map((pane) => {
        const collapsed = layout.collapsed.includes(pane.id)
        const size = layout.sizes[pane.id] ?? pane.size ?? 240
        return (
          <div
            key={pane.id}
            className="vs-pane-slot"
            data-collapsed={collapsed || undefined}
            style={{ width: collapsed ? 0 : size }}
          >
            <div className="vs-pane-slot-inner" hidden={collapsed}>
              {pane.content}
            </div>
            <Splitter
              label={t('ui.resizePane', { pane: pane.label })}
              value={collapsed ? 0 : size}
              min={pane.min ?? 140}
              max={pane.max ?? 480}
              onDrag={(delta, start) => resize(pane, start + delta)}
              onStep={(delta) => resize(pane, (collapsed ? 0 : size) + delta)}
              onToggle={() => toggle(pane.id)}
              onEdge={(edge) => resize(pane, edge === 'min' ? (pane.min ?? 140) : (pane.max ?? 480))}
            />
          </div>
        )
      })}
      <div className="vs-pane-main" ref={mainRef}>
        <div className="vs-pane-main-part" style={split ? { flex: `0 0 ${layout.split * 100}%` } : undefined}>
          {children}
        </div>
        {split ? (
          <>
            <Splitter
              label={t('ui.resizePreview')}
              value={Math.round(layout.split * 100)}
              min={25}
              max={75}
              onDrag={(delta, start) => {
                const width = mainRef.current?.clientWidth ?? 1
                setLayout((current) => ({
                  ...current,
                  split: Math.min(0.75, Math.max(0.25, (start + delta) / width)),
                }))
              }}
              startOf={() => layout.split * (mainRef.current?.clientWidth ?? 0)}
              onStep={(delta) =>
                setLayout((current) => ({
                  ...current,
                  split: Math.min(0.75, Math.max(0.25, current.split + delta / 400)),
                }))
              }
              onEdge={(edge) => setLayout((current) => ({ ...current, split: edge === 'min' ? 0.25 : 0.75 }))}
            />
            <div className="vs-pane-main-part vs-pane-split">{split}</div>
          </>
        ) : null}
      </div>
    </div>
  )
}

function Splitter({
  label,
  value,
  min,
  max,
  onDrag,
  onStep,
  onToggle,
  onEdge,
  startOf,
}: {
  label: string
  value: number
  min: number
  max: number
  onDrag: (delta: number, start: number) => void
  onStep: (delta: number) => void
  onToggle?: () => void
  onEdge: (edge: 'min' | 'max') => void
  startOf?: () => number
}) {
  const drag = useRef<{ x: number; start: number } | null>(null)
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable window splitter is role="separator" in WAI-ARIA, there is no element for it
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className="vs-splitter"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, start: startOf ? startOf() : value }
      }}
      onPointerMove={(event) => {
        if (drag.current) onDrag(event.clientX - drag.current.x, drag.current.start)
      }}
      onPointerUp={() => {
        drag.current = null
      }}
      onDoubleClick={onToggle}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.shiftKey ? 64 : 16
        if (event.key === 'ArrowLeft') onStep(-step)
        else if (event.key === 'ArrowRight') onStep(step)
        else if (event.key === 'Home') onEdge('min')
        else if (event.key === 'End') onEdge('max')
        else if (event.key === 'Enter' && onToggle) onToggle()
        else return
        event.preventDefault()
      }}
    />
  )
}

/** A scrolling region with thin scrollbars on the tokens. Keyboard: focusable when it scrolls, arrows scroll. */
export function ScrollArea({
  children,
  className,
  style,
  label,
}: {
  children: ReactNode
  className?: string
  style?: CSSProperties
  label?: string
}) {
  return (
    <BaseScrollArea.Root className={cx('vs-scroll', className)} style={style}>
      <BaseScrollArea.Viewport className="vs-scroll-viewport" aria-label={label}>
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar className="vs-scrollbar" orientation="vertical">
        <BaseScrollArea.Thumb className="vs-scroll-thumb" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  )
}

export interface TreeNode {
  id: string
  label: ReactNode
  icon?: IconComponent
  /** After the label, such as a count. */
  trailing?: ReactNode
  children?: TreeNode[]
}

export interface TreeProps {
  nodes: TreeNode[]
  label: string
  selected?: string
  onSelect?: (id: string) => void
  /** Ids of open branches. Uncontrolled when left out: every branch starts open. */
  expanded?: string[]
  onExpandedChange?: (ids: string[]) => void
  className?: string
}

/**
 * A tree: grouped types, nested structure.
 *
 * Keyboard: one Tab stop. Up and Down move; Right opens a branch or moves
 * into it, Left closes it or moves to its parent; Home and End jump; Enter
 * or Space selects.
 */
export function Tree({
  nodes,
  label,
  selected,
  onSelect,
  expanded: controlled,
  onExpandedChange,
  className,
}: TreeProps) {
  const allBranches = (list: TreeNode[]): string[] =>
    list.flatMap((n) => (n.children?.length ? [n.id, ...allBranches(n.children)] : []))
  const [own, setOwn] = useState<string[]>(() => allBranches(nodes))
  const expanded = controlled ?? own
  const setExpanded = (ids: string[]) => (onExpandedChange ? onExpandedChange(ids) : setOwn(ids))
  const [focused, setFocused] = useState<string | undefined>(selected ?? nodes[0]?.id)

  const visible: { node: TreeNode; level: number; parent?: string }[] = []
  const walk = (list: TreeNode[], level: number, parent?: string) => {
    for (const node of list) {
      visible.push({ node, level, parent })
      if (node.children?.length && expanded.includes(node.id)) walk(node.children, level + 1, node.id)
    }
  }
  walk(nodes, 1)
  const refs = useRef(new Map<string, HTMLDivElement>())
  const focus = (id: string | undefined) => {
    if (!id) return
    setFocused(id)
    refs.current.get(id)?.focus()
  }

  return (
    <div role="tree" aria-label={label} className={cx('vs-tree', className)}>
      {visible.map(({ node, level, parent }, index) => {
        const branch = Boolean(node.children?.length)
        const open = expanded.includes(node.id)
        const Glyph = node.icon
        return (
          <div
            key={node.id}
            ref={(el) => {
              if (el) refs.current.set(node.id, el)
              else refs.current.delete(node.id)
            }}
            role="treeitem"
            aria-level={level}
            aria-expanded={branch ? open : undefined}
            aria-selected={node.id === selected}
            tabIndex={node.id === (focused ?? visible[0]?.node.id) ? 0 : -1}
            className={cx('vs-list-row', 'vs-tree-item', node.id === selected && 'vs-selected')}
            style={{ paddingInlineStart: `calc(var(--vs-pane-pad) + ${(level - 1) * 16}px)` }}
            onClick={() => {
              setFocused(node.id)
              if (branch) setExpanded(open ? expanded.filter((id) => id !== node.id) : [...expanded, node.id])
              onSelect?.(node.id)
            }}
            onKeyDown={(event) => {
              const key = event.key
              if (key === 'ArrowDown') focus(visible[index + 1]?.node.id)
              else if (key === 'ArrowUp') focus(visible[index - 1]?.node.id)
              else if (key === 'Home') focus(visible[0]?.node.id)
              else if (key === 'End') focus(visible[visible.length - 1]?.node.id)
              else if (key === 'ArrowRight' && branch) {
                if (!open) setExpanded([...expanded, node.id])
                else focus(visible[index + 1]?.node.id)
              } else if (key === 'ArrowLeft') {
                if (branch && open) setExpanded(expanded.filter((id) => id !== node.id))
                else focus(parent)
              } else if (key === 'Enter' || key === ' ') onSelect?.(node.id)
              else return
              event.preventDefault()
            }}
          >
            <span className="vs-tree-twisty" aria-hidden="true">
              {branch ? open ? <icons.ChevronDown /> : <icons.ChevronRight /> : null}
            </span>
            {Glyph ? <Glyph /> : null}
            <span className="vs-row-main">
              <span className="vs-row-title">{node.label}</span>
            </span>
            {node.trailing ? <span className="vs-row-trailing">{node.trailing}</span> : null}
          </div>
        )
      })}
    </div>
  )
}
