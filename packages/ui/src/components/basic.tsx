/**
 * Layout and display primitives that need no behaviour library: buttons,
 * stacks, badges, status marks, banners and the rest. Every colour comes
 * from a semantic token in `styles.ts`; nothing here names a colour.
 */
import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  createContext,
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useContext,
} from 'react'
import { type IconComponent, icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { Tooltip } from './overlays.js'

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

export type ButtonVariant = 'default' | 'primary' | 'quiet' | 'danger'
export type ButtonSize = 'md' | 'sm'

interface ButtonOwnProps {
  variant?: ButtonVariant
  size?: ButtonSize
  /** An icon before the label. */
  icon?: IconComponent
  /** An icon after the label, such as a chevron on a menu button. */
  iconEnd?: IconComponent
  /** Shows a busy state and keeps the button's width. The button stays focusable. */
  busy?: boolean
}

export type ButtonProps = ButtonOwnProps & ButtonHTMLAttributes<HTMLButtonElement>

/**
 * A button. `primary` is the one main action of a view (black on light,
 * white on dark); `quiet` has no edge until hovered; `danger` is for
 * destructive actions.
 *
 * Keyboard: Tab focuses it, Enter and Space press it. Disabled buttons are
 * skipped by Tab; a `busy` one is not, and announces `aria-busy`.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    size = 'md',
    icon: Lead,
    iconEnd: Trail,
    busy,
    className,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('vs-btn', `vs-btn-${variant}`, size === 'sm' && 'vs-btn-sm', className)}
      aria-busy={busy || undefined}
      data-busy={busy || undefined}
      {...rest}
    >
      {Lead ? <Lead /> : null}
      {children}
      {Trail ? <Trail /> : null}
    </button>
  )
})

/** A link drawn as a button, for actions that are navigation. Same keyboard contract as a link. */
export const ButtonLink = forwardRef<
  HTMLAnchorElement,
  ButtonOwnProps & AnchorHTMLAttributes<HTMLAnchorElement>
>(function ButtonLink(
  { variant = 'default', size = 'md', icon: Lead, iconEnd: Trail, className, children, ...rest },
  ref,
) {
  return (
    <a
      ref={ref}
      className={cx('vs-btn', `vs-btn-${variant}`, size === 'sm' && 'vs-btn-sm', className)}
      {...rest}
    >
      {Lead ? <Lead /> : null}
      {children}
      {Trail ? <Trail /> : null}
    </a>
  )
})

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconComponent
  /** The button's accessible name, also shown as its tooltip. Required: an icon alone names nothing. */
  label: string
  variant?: Exclude<ButtonVariant, 'primary'>
  size?: ButtonSize
  /** Show `label` as a tooltip on hover and focus. On by default. */
  tooltip?: boolean
  /** A shortcut to show in the tooltip, such as `⌘K`. */
  shortcut?: string
}

/**
 * A square button with one icon. Its target is the control height (28 px
 * compact, 24 px small), never under 24 px.
 *
 * Keyboard: as `Button`. The tooltip shows on focus as well as hover.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon: Glyph,
    label,
    variant = 'quiet',
    size = 'md',
    tooltip = true,
    shortcut,
    className,
    type = 'button',
    ...rest
  },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      className={cx('vs-btn', 'vs-icon-btn', `vs-btn-${variant}`, size === 'sm' && 'vs-btn-sm', className)}
      {...rest}
    >
      <Glyph />
    </button>
  )
  return tooltip ? (
    <Tooltip content={label} shortcut={shortcut}>
      {button}
    </Tooltip>
  ) : (
    button
  )
})

type Gap = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
interface FlexProps extends HTMLAttributes<HTMLDivElement> {
  gap?: Gap
  align?: CSSProperties['alignItems']
  justify?: CSSProperties['justifyContent']
  wrap?: boolean
  as?: 'div' | 'section' | 'nav' | 'header' | 'footer'
}

function flexStyle(
  direction: 'row' | 'column',
  { gap, align, justify, wrap, style }: FlexProps,
): CSSProperties {
  return {
    display: 'flex',
    flexDirection: direction,
    gap: gap === undefined ? undefined : gap === 0 ? 0 : `var(--vs-space-${gap})`,
    alignItems: align,
    justifyContent: justify,
    flexWrap: wrap ? 'wrap' : undefined,
    ...style,
  }
}

/** Children in a column with a token gap. */
export function Stack({ gap = 3, align, justify, wrap, as: Tag = 'div', style, ...rest }: FlexProps) {
  return <Tag style={flexStyle('column', { gap, align, justify, wrap, style })} {...rest} />
}

/** Children in a row, centred on the cross axis, with a token gap. */
export function Inline({
  gap = 2,
  align = 'center',
  justify,
  wrap,
  as: Tag = 'div',
  style,
  ...rest
}: FlexProps) {
  return <Tag style={flexStyle('row', { gap, align, justify, wrap, style })} {...rest} />
}

/**
 * A row of controls with `role="toolbar"`.
 *
 * Keyboard: the toolbar is one Tab stop; Left and Right move between its
 * buttons, Home and End go to the first and last.
 */
export function Toolbar({
  label,
  className,
  children,
  onKeyDown,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { label: string }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cx('vs-toolbar', className)}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
        if (!keys.includes(event.key)) return
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [role="button"], a[href], select, input',
          ),
        ]
        const index = items.indexOf(document.activeElement as HTMLElement)
        if (index < 0) return
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
        event.preventDefault()
      }}
      {...rest}
    >
      {children}
    </div>
  )
}

/** A keyboard key or shortcut, such as `<Kbd>⌘K</Kbd>`. */
export function Kbd({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <kbd className={cx('vs-kbd', className)} {...rest} />
}

export type Tone = 'neutral' | 'danger' | 'warn' | 'ok' | 'info'

/** A short label in a pill. Never wraps. Colour is for status only; the words carry the meaning. */
export function Badge({
  tone = 'neutral',
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return <span className={cx('vs-badge', `vs-badge-${tone}`, className)} {...rest} />
}

/**
 * A number beside a label, such as a tab's or a section's. One shape for
 * every count; `danger` for a count of problems, which is red wherever it
 * appears. Give it an `aria-label` when the number alone says too little.
 */
export function Count({
  tone = 'neutral',
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: 'neutral' | 'danger' }) {
  return <span className={cx('vs-count', tone === 'danger' && 'vs-count-danger', className)} {...rest} />
}

export type DocumentState = 'draft' | 'changed' | 'published'

/**
 * The mark for a document's state, not by hue alone: draft is a hollow
 * amber ring, unpublished changes a filled amber dot, published a filled
 * green dot. With `showLabel` the words sit beside it; without, they are
 * its accessible name.
 */
export function StatusDot({
  state,
  label: given,
  showLabel = false,
  className,
}: {
  state: DocumentState
  label?: string
  showLabel?: boolean
  className?: string
}) {
  const { t } = useStrings()
  const label = given ?? t(`ui.state.${state}`)
  return (
    <span className={cx('vs-status', className)}>
      {showLabel ? (
        <span className={cx('vs-status-dot', `vs-status-${state}`)} aria-hidden />
      ) : (
        <span className={cx('vs-status-dot', `vs-status-${state}`)} role="img" aria-label={label} />
      )}
      {showLabel ? <span>{label}</span> : null}
    </span>
  )
}

/** A person's picture or initials. `name` is the accessible name. */
export function Avatar({
  name,
  src,
  size = 24,
  className,
}: {
  name: string
  src?: string
  size?: number
  className?: string
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
  return (
    <span
      className={cx('vs-avatar', className)}
      role="img"
      aria-label={name}
      style={{ width: size, height: size }}
    >
      {src ? <img src={src} alt="" /> : <span aria-hidden="true">{initials || '?'}</span>}
    </span>
  )
}

const TONE_ICON: Record<Tone, IconComponent> = {
  neutral: icons.Info,
  info: icons.Info,
  ok: icons.Success,
  warn: icons.Warning,
  danger: icons.Error,
}

/**
 * A message across the top of a region: conflicts, sign-in loss, errors.
 * `danger` banners are `role="alert"` and are announced when they appear;
 * the others are `role="status"`.
 */
export function Banner({
  tone = 'info',
  title,
  actions,
  children,
  className,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, 'title'> & { tone?: Tone; title?: ReactNode; actions?: ReactNode }) {
  const Glyph = TONE_ICON[tone]
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cx('vs-banner', `vs-banner-${tone}`, className)}
      {...rest}
    >
      <Glyph />
      <div className="vs-banner-body">
        {title ? <div className="vs-banner-title">{title}</div> : null}
        {children}
        {actions ? <div className="vs-banner-actions">{actions}</div> : null}
      </div>
    </div>
  )
}

/** What a region shows when it has nothing: a sentence, and the action that fills it. */
export function EmptyState({
  title,
  children,
  action,
  icon: Glyph,
  className,
}: {
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  icon?: IconComponent
  className?: string
}) {
  return (
    <div className={cx('vs-empty-state', className)}>
      {Glyph ? <Glyph size={20} /> : null}
      <div className="vs-empty-title">{title}</div>
      {children ? <div className="vs-empty-text">{children}</div> : null}
      {action}
    </div>
  )
}

/** A placeholder while content loads. Hidden from assistive tech; mark the region `aria-busy` instead. */
export function Skeleton({
  width = '100%',
  height = '1em',
  className,
}: {
  width?: CSSProperties['width']
  height?: CSSProperties['height']
  className?: string
}) {
  return <span className={cx('vs-skeleton', className)} aria-hidden="true" style={{ width, height }} />
}

export interface ListRowProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  /** A second line, such as "Edited 12 seconds ago by Ada". Makes the row two lines tall. */
  meta?: ReactNode
  /** Before the title: a `StatusDot`, an icon or a thumbnail. */
  leading?: ReactNode
  /** After the title: a count, a badge, a type name. */
  trailing?: ReactNode
  selected?: boolean
  /** Makes the whole row a link. */
  href?: string
  /** Makes the whole row a button. Ignored with `href`. */
  onSelect?: () => void
}

/**
 * One row of a list: a type, a document, a history entry. The whole row is
 * the target. A selected row has `aria-current="page"` (links) or
 * `aria-pressed` (buttons), and the stronger grey.
 *
 * Keyboard: a link or button row is one Tab stop and opens with Enter (and
 * Space for buttons). Lists of many rows should sit in a `Tree` or use
 * roving focus so that Tab leaves the list in one step.
 */
export function ListRow({
  title,
  meta,
  leading,
  trailing,
  selected,
  href,
  onSelect,
  className,
  ...rest
}: ListRowProps) {
  const body = (
    <>
      {leading ? <span className="vs-row-leading">{leading}</span> : null}
      <span className="vs-row-main">
        <span className="vs-row-title">{title}</span>
        {meta ? <span className="vs-row-meta">{meta}</span> : null}
      </span>
      {trailing ? <span className="vs-row-trailing">{trailing}</span> : null}
    </>
  )
  const classes = cx('vs-list-row', meta ? 'vs-list-row-2' : null, selected && 'vs-selected', className)
  if (href)
    return (
      <a href={href} className={classes} aria-current={selected ? 'page' : undefined} {...rest}>
        {body}
      </a>
    )
  if (onSelect)
    return (
      <button type="button" className={classes} aria-pressed={selected} onClick={onSelect} {...rest}>
        {body}
      </button>
    )
  return (
    <div className={classes} {...rest}>
      {body}
    </div>
  )
}

/**
 * Set by a `PaneGroup` around each of its side panes: how the pane inside
 * hides itself. A `Pane` drawn there adds a Hide button to its header.
 */
export interface PaneSlotControl {
  /** Lowercase, for "Hide {pane}". */
  label: string
  hide(): void
  /** The Hide button, so focus can come back to it when the pane is shown again. */
  hideRef: Ref<HTMLButtonElement>
}

export const PaneSlotContext = createContext<PaneSlotControl | null>(null)

/** A region with a header row and a scrolling body, the unit of the Studio's layout. */
export function Pane({
  title,
  actions,
  children,
  className,
  label,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, 'title'> & { title?: ReactNode; actions?: ReactNode; label?: string }) {
  const slot = useContext(PaneSlotContext)
  const { t } = useStrings()
  return (
    <section className={cx('vs-pane', className)} aria-label={label} {...rest}>
      {title || actions || slot ? (
        <header className="vs-pane-head">
          <div className="vs-pane-title">{title}</div>
          {actions || slot ? (
            <div className="vs-pane-actions">
              {actions}
              {slot ? (
                <IconButton
                  ref={slot.hideRef}
                  icon={icons.PanelLeft}
                  label={t('ui.hidePane', { pane: slot.label })}
                  aria-expanded={true}
                  onClick={slot.hide}
                  className="vs-pane-hide"
                />
              ) : null}
            </div>
          ) : null}
        </header>
      ) : null}
      <div className="vs-pane-body">{children}</div>
    </section>
  )
}

export interface DataTableColumn<Row> {
  key: string
  header: ReactNode
  cell: (row: Row) => ReactNode
  /** Header cells for rows, such as the field name in a comparison. */
  rowHeader?: boolean
  width?: CSSProperties['width']
}

/**
 * A plain table: the comparison of two versions, a list with columns.
 * `highlight` marks cells (such as the side chosen in a conflict) with the
 * selection grey and a check, not colour alone.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  highlight,
  rowProps,
  className,
  ...rest
}: {
  columns: DataTableColumn<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
  caption?: ReactNode
  highlight?: (row: Row, column: string) => boolean
  /** Attributes for each row's `<tr>`, such as a `data-` hook. */
  rowProps?: (row: Row) => HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string>
  className?: string
} & Omit<HTMLAttributes<HTMLTableElement>, 'children'>) {
  const { t } = useStrings()
  return (
    <table className={cx('vs-table', className)} {...rest}>
      {caption ? <caption>{caption}</caption> : null}
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" style={{ width: column.width }}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} {...rowProps?.(row)}>
            {columns.map((column) => {
              const marked = highlight?.(row, column.key) ?? false
              const content = (
                <>
                  {column.cell(row)}
                  {marked ? <icons.Check className="vs-table-mark" label={t('ui.chosen')} /> : null}
                </>
              )
              return column.rowHeader ? (
                <th key={column.key} scope="row" className={marked ? 'vs-selected' : undefined}>
                  {content}
                </th>
              ) : (
                <td key={column.key} className={marked ? 'vs-selected' : undefined}>
                  {content}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Text only screen readers read, such as a live save state. */
export function VisuallyHidden({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx('vs-visually-hidden', className)} {...rest} />
}
