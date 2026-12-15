/** The scheme and density switches the Studio's rail carries. */
import { icons } from '../icons.js'
import { useDensity, useScheme } from '../theme/provider.js'
import { IconButton } from './basic.js'

const NEXT = { system: 'light', light: 'dark', dark: 'system' } as const
const NAME = { system: 'System', light: 'Light', dark: 'Dark' } as const

/**
 * Cycles system, light and dark. Its label says the current setting and
 * what a press does. Hidden when the theme locks the scheme.
 */
export function SchemeSwitch({ size }: { size?: 'md' | 'sm' }) {
  const { scheme, cycle, locked } = useScheme()
  if (locked) return null
  const Glyph = scheme === 'system' ? icons.System : scheme === 'dark' ? icons.Moon : icons.Sun
  return (
    <IconButton
      icon={Glyph}
      size={size}
      label={`Colour scheme: ${NAME[scheme]}. Switch to ${NAME[NEXT[scheme]].toLowerCase()}`}
      onClick={cycle}
    />
  )
}

/** Switches compact and comfortable density. */
export function DensitySwitch({ size }: { size?: 'md' | 'sm' }) {
  const { density, toggle } = useDensity()
  return (
    <IconButton
      icon={icons.Density}
      size={size}
      label={
        density === 'compact'
          ? 'Density: compact. Switch to comfortable'
          : 'Density: comfortable. Switch to compact'
      }
      onClick={toggle}
      aria-pressed={density === 'comfortable'}
    />
  )
}
