/**
 * Tier 3, size and shape tokens. Density is one attribute,
 * `data-vs-density`, and it changes only the tokens in `DENSITY`; no
 * component has a density rule of its own.
 */

export type Density = 'compact' | 'comfortable'
export type Radius = 'none' | 'sm' | 'md' | 'lg'

export const FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
export const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/** Tokens that change with density. Compact is the default (13 px type, 28 px controls). */
export const DENSITY: Record<Density, Record<string, string>> = {
  compact: {
    'text-xs': '11px',
    'text-sm': '12px',
    'text-md': '13px',
    'text-lg': '15px',
    'text-xl': '18px',
    'line-height': '1.45',
    'control-h': '28px',
    'control-h-sm': '24px',
    'row-h': '30px',
    'row-h-2': '44px',
    'field-gap': '12px',
    'pane-pad': '12px',
  },
  comfortable: {
    'text-xs': '12px',
    'text-sm': '13px',
    'text-md': '14px',
    'text-lg': '16px',
    'text-xl': '20px',
    'line-height': '1.5',
    'control-h': '34px',
    'control-h-sm': '28px',
    'row-h': '38px',
    'row-h-2': '54px',
    'field-gap': '18px',
    'pane-pad': '16px',
  },
}

export const RADII: Record<Radius, Record<'radius-sm' | 'radius-md' | 'radius-lg', string>> = {
  none: { 'radius-sm': '0', 'radius-md': '0', 'radius-lg': '0' },
  sm: { 'radius-sm': '2px', 'radius-md': '4px', 'radius-lg': '6px' },
  md: { 'radius-sm': '4px', 'radius-md': '6px', 'radius-lg': '10px' },
  lg: { 'radius-sm': '6px', 'radius-md': '10px', 'radius-lg': '14px' },
}

/** Tokens that change with neither scheme nor density. */
export const FIXED: Record<string, string> = {
  font: FONT,
  'font-mono': FONT_MONO,
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '20px',
  'space-6': '24px',
  'space-7': '32px',
  'space-8': '40px',
  'rail-w': '40px',
  'icon-size': '16px',
  duration: '120ms',
  'focus-width': '2px',
  'z-overlay': '50',
}
