/** The scheme and density switches the Studio's rail carries. */
import { icons } from '../icons.js'
import { useStrings } from '../strings.js'
import { useDensity, useScheme } from '../theme/provider.js'
import { IconButton } from './basic.js'

/**
 * Cycles system, light and dark. Its label says the current setting and
 * what a press does. Hidden when the theme locks the scheme.
 */
export function SchemeSwitch({ size }: { size?: 'md' | 'sm' }) {
  const { scheme, cycle, locked } = useScheme()
  const { t } = useStrings()
  if (locked) return null
  const Glyph = scheme === 'system' ? icons.System : scheme === 'dark' ? icons.Moon : icons.Sun
  return <IconButton icon={Glyph} size={size} label={t(`ui.scheme.${scheme}`)} onClick={cycle} />
}

/** Switches compact and comfortable density. */
export function DensitySwitch({ size }: { size?: 'md' | 'sm' }) {
  const { density, toggle } = useDensity()
  const { t } = useStrings()
  return (
    <IconButton
      icon={icons.Density}
      size={size}
      label={t(`ui.density.${density}`)}
      onClick={toggle}
      aria-pressed={density === 'comfortable'}
    />
  )
}
