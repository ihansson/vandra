/**
 * The plugin's icon: a stack of sheets, for a group of drafts that goes out
 * together. Drawn as `@vandracms/ui`'s icons are, so it takes their place on
 * the rail and in a badge, and kept here rather than in `@vandracms/ui`, whose
 * `Inbox` the Studio already uses on its rail.
 */
import type { IconProps } from '@vandracms/ui'

export function ReleaseIcon({ label, size = 16, ...rest }: IconProps) {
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
    >
      <path d="M8 2.5 13.5 5 8 7.5 2.5 5z" />
      <path d="M2.5 8 8 10.5 13.5 8M2.5 11 8 13.5 13.5 11" />
    </svg>
  )
}
ReleaseIcon.displayName = 'ReleaseIcon'
