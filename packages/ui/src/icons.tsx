/**
 * The icon set: inline SVG on a 16 px grid, 1.5 px strokes, `currentColor`.
 * No icon font and no emoji. An icon is decoration (`aria-hidden`) unless
 * it is given a `label`, in which case it is an image with that name; an
 * icon-only button takes its name from `IconButton`'s `label` instead.
 */
import type { SVGProps } from 'react'

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** A name for the icon on its own. Leave it out when the icon sits beside text or inside a labelled button. */
  label?: string
  size?: number
}

function make(name: string, paths: string) {
  // biome-ignore lint/correctness/noComponentHookFactories: each icon is made once, at module load, never during a render
  function Icon({ label, size = 16, ...rest }: IconProps) {
    return (
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="vs-icon-svg"
        aria-hidden={label ? undefined : true}
        role={label ? 'img' : undefined}
        aria-label={label}
        focusable="false"
        {...rest}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: fixed path data defined in this file
        dangerouslySetInnerHTML={{ __html: paths }}
      />
    )
  }
  Icon.displayName = `${name}Icon`
  return Icon
}

export const icons = {
  Document: make('Document', '<path d="M4 2h5.5L13 5.5V14H4z"/><path d="M9.5 2v3.5H13M6.5 8.5h4M6.5 11h4"/>'),
  Image: make(
    'Image',
    '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 11l3.5-3.5 3 3 2-2L14 12"/><circle cx="10.5" cy="6" r="1"/>',
  ),
  Globe: make(
    'Globe',
    '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>',
  ),
  Search: make('Search', '<circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25L13.5 13.5"/>'),
  Plus: make('Plus', '<path d="M8 3v10M3 8h10"/>'),
  Minus: make('Minus', '<path d="M3 8h10"/>'),
  Close: make('Close', '<path d="M4 4l8 8M12 4l-8 8"/>'),
  Check: make('Check', '<path d="M3 8.5l3 3 7-7"/>'),
  ChevronDown: make('ChevronDown', '<path d="M4 6l4 4 4-4"/>'),
  ChevronUp: make('ChevronUp', '<path d="M4 10l4-4 4 4"/>'),
  ChevronRight: make('ChevronRight', '<path d="M6 4l4 4-4 4"/>'),
  ChevronLeft: make('ChevronLeft', '<path d="M10 4L6 8l4 4"/>'),
  ChevronUpDown: make('ChevronUpDown', '<path d="M5 6l3-3 3 3M5 10l3 3 3-3"/>'),
  ArrowUp: make('ArrowUp', '<path d="M8 13V3M4 7l4-4 4 4"/>'),
  ArrowDown: make('ArrowDown', '<path d="M8 3v10M4 9l4 4 4-4"/>'),
  ArrowLeft: make('ArrowLeft', '<path d="M13 8H3M7 4L3 8l4 4"/>'),
  More: make(
    'More',
    '<circle cx="3.5" cy="8" r=".75"/><circle cx="8" cy="8" r=".75"/><circle cx="12.5" cy="8" r=".75"/>',
  ),
  Grip: make(
    'Grip',
    '<circle cx="6" cy="4" r=".6"/><circle cx="10" cy="4" r=".6"/><circle cx="6" cy="8" r=".6"/><circle cx="10" cy="8" r=".6"/><circle cx="6" cy="12" r=".6"/><circle cx="10" cy="12" r=".6"/>',
  ),
  Copy: make(
    'Copy',
    '<rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10.5V4.5A1.5 1.5 0 0 1 4.5 3h6"/>',
  ),
  Trash: make('Trash', '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9"/>'),
  Edit: make('Edit', '<path d="M10.5 3l2.5 2.5L6 12.5 3 13l.5-3z"/>'),
  Inbox: make(
    'Inbox',
    '<path d="M2 9.5 3.7 4.2a1 1 0 0 1 1-.7h6.6a1 1 0 0 1 1 .7L14 9.5V12a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/><path d="M2 9.5h3.25l.75 1.5h4l.75-1.5H14"/>',
  ),
  Eye: make(
    'Eye',
    '<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  ),
  Reload: make('Reload', '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.5H11"/>'),
  History: make('History', '<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5"/><path d="M8 5v3l2 1.5"/>'),
  Link: make(
    'Link',
    '<path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.75.75M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.75-.75"/>',
  ),
  Warning: make('Warning', '<path d="M8 2.5l6 10.5H2z"/><path d="M8 6.5v3M8 11.25v.01"/>'),
  Error: make('Error', '<circle cx="8" cy="8" r="6"/><path d="M8 5v3.5M8 10.75v.01"/>'),
  Info: make('Info', '<circle cx="8" cy="8" r="6"/><path d="M8 7.5V11M8 5.25v.01"/>'),
  Success: make('Success', '<circle cx="8" cy="8" r="6"/><path d="M5.5 8.25l1.75 1.75 3.25-3.5"/>'),
  Sun: make(
    'Sun',
    '<circle cx="8" cy="8" r="3"/><path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>',
  ),
  Moon: make('Moon', '<path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z"/>'),
  System: make('System', '<rect x="2" y="3" width="12" height="8.5" rx="1.5"/><path d="M6 14h4M8 11.5V14"/>'),
  Density: make('Density', '<path d="M3 4h10M3 8h10M3 12h10"/>'),
  Sort: make('Sort', '<path d="M4 3v10M4 13l-2-2M4 13l2-2M9 4h5M9 8h4M9 12h2.5"/>'),
  Filter: make('Filter', '<path d="M2.5 3.5h11l-4.25 5v4l-2.5 1v-5z"/>'),
  Calendar: make(
    'Calendar',
    '<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>',
  ),
  Comment: make('Comment', '<path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z"/>'),
  User: make(
    'User',
    '<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 13.5c.75-2.5 2.75-3.75 5.25-3.75s4.5 1.25 5.25 3.75"/>',
  ),
  Command: make(
    'Command',
    '<path d="M6 6h4v4H6zM6 6V4.5A1.5 1.5 0 1 0 4.5 6zM10 6h1.5A1.5 1.5 0 1 0 10 4.5zM10 10v1.5a1.5 1.5 0 1 0 1.5-1.5zM6 10H4.5A1.5 1.5 0 1 0 6 11.5z"/>',
  ),
  Upload: make('Upload', '<path d="M8 10.5V2.5M4.5 6L8 2.5 11.5 6M2.5 10.5v3h11v-3"/>'),
  External: make('External', '<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4"/>'),
  Bold: make(
    'Bold',
    '<path d="M4.5 2.75h4.25a2.5 2.5 0 0 1 0 5H4.5zM4.5 7.75h5a2.75 2.75 0 0 1 0 5.5h-5z"/>',
  ),
  Italic: make('Italic', '<path d="M7 2.75h5M4 13.25h5M10 2.75l-4 10.5"/>'),
  Code: make('Code', '<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/>'),
  ListBullet: make(
    'ListBullet',
    '<path d="M6.5 4h7M6.5 8h7M6.5 12h7"/><circle cx="3" cy="4" r=".6"/><circle cx="3" cy="8" r=".6"/><circle cx="3" cy="12" r=".6"/>',
  ),
  ListNumber: make(
    'ListNumber',
    '<path d="M6.5 4h7M6.5 8h7M6.5 12h7M2.5 3l1-.5v3M2.5 10.5h1.5l-1.5 2h1.5"/>',
  ),
  PanelLeft: make('PanelLeft', '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6 2.5v11"/>'),
  Split: make('Split', '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M8 2.5v11"/>'),
  Undo: make('Undo', '<path d="M5.5 4L2.5 7l3 3"/><path d="M2.5 7h7a3.5 3.5 0 0 1 0 7H7"/>'),
  Redo: make('Redo', '<path d="M10.5 4l3 3-3 3"/><path d="M13.5 7h-7a3.5 3.5 0 0 0 0 7H9"/>'),
  Expand: make('Expand', '<path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9"/>'),
  Shrink: make('Shrink', '<path d="M13.5 6.5h-4v-4M9.5 6.5L14 2M2.5 9.5h4v4M6.5 9.5L2 14"/>'),
  Braces: make(
    'Braces',
    '<path d="M5.5 2.5H5A1.5 1.5 0 0 0 3.5 4v2.25L2.5 8l1 1.75V12A1.5 1.5 0 0 0 5 13.5h.5M10.5 2.5h.5A1.5 1.5 0 0 1 12.5 4v2.25l1 1.75-1 1.75V12a1.5 1.5 0 0 1-1.5 1.5h-.5"/>',
  ),
  Language: make(
    'Language',
    '<path d="M2 3.5h7M5.5 2v1.5M3.5 3.5c.5 2.5 2.5 4.5 5 5.5M7.5 3.5C7 6 5 8 2.5 9M8.5 14l2.75-6.5L14 14M9.5 12h3.5"/>',
  ),
} as const

export type IconName = keyof typeof icons
export type IconComponent = (typeof icons)[IconName]

/** One icon by name, for slots and configuration that hold names. */
export function Icon({ name, ...rest }: IconProps & { name: IconName }) {
  const Component = icons[name]
  return <Component {...rest} />
}
