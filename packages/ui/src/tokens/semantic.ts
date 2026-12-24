/**
 * Tier 2, semantic tokens: the only colours components read. Each is a
 * reference to a scale step (or a raw colour) per scheme, so a theme can
 * change any of them without touching a component.
 */
import type { ScaleName, Scheme, Step } from './scale.js'

export const COLOR_TOKENS = [
  // Surfaces
  'bg',
  'surface',
  'surface-raised',
  'surface-sunken',
  'field',
  // Text
  'text',
  'text-muted',
  'text-faint',
  'text-on-accent',
  // Lines
  'border',
  'border-strong',
  'focus',
  // Interaction
  'hover',
  'active',
  'selected',
  'accent',
  'accent-hover',
  // Status
  'danger',
  'danger-bg',
  'danger-border',
  'danger-text',
  'warn',
  'warn-bg',
  'warn-border',
  'warn-text',
  'ok',
  'ok-bg',
  'ok-border',
  'ok-text',
  'info',
  'info-bg',
  'info-border',
  'info-text',
  // Document state
  'state-draft',
  'state-published',
  'state-changed',
  // Overlays
  'backdrop',
] as const

export type ColorToken = (typeof COLOR_TOKENS)[number]

/** A value in the default theme: a scale step, or a literal CSS colour. */
export type TokenRef = readonly [ScaleName, Step] | string

const g = (step: Step) => ['grey', step] as const
const status = (name: 'red' | 'amber' | 'green') => ({
  base: [name, 9] as const,
  bg: [name, 3] as const,
  border: [name, 7] as const,
  text: [name, 11] as const,
})

function defaults(scheme: Scheme): Record<ColorToken, TokenRef> {
  const light = scheme === 'light'
  const red = status('red')
  const amber = status('amber')
  const green = status('green')
  return {
    bg: g(light ? 3 : 1),
    surface: g(light ? 2 : 3),
    'surface-raised': g(light ? 1 : 4),
    'surface-sunken': g(light ? 4 : 2),
    // Where text is typed. Lighter than the page in light, so an empty form does not read as disabled;
    // in dark a step under the pane, as before.
    field: g(light ? 1 : 2),
    text: g(12),
    'text-muted': g(11),
    'text-faint': g(10),
    'text-on-accent': g(light ? 2 : 1),
    border: g(light ? 7 : 6),
    'border-strong': g(8),
    focus: g(12),
    hover: g(5),
    active: g(light ? 6 : 7),
    selected: g(light ? 6 : 7),
    // No key colour: the accent is the text colour, so the primary button is black on light and white on dark.
    accent: g(12),
    'accent-hover': g(11),
    danger: red.base,
    'danger-bg': red.bg,
    'danger-border': red.border,
    'danger-text': red.text,
    warn: amber.base,
    'warn-bg': amber.bg,
    'warn-border': amber.border,
    'warn-text': amber.text,
    ok: green.base,
    'ok-bg': green.bg,
    'ok-border': green.border,
    'ok-text': green.text,
    // Information is not a status that needs a colour: it stays neutral.
    info: g(11),
    'info-bg': g(light ? 5 : 4),
    'info-border': g(light ? 7 : 6),
    'info-text': g(12),
    // Not by hue alone: draft is a hollow ring, changed a filled dot, both amber; published a filled green dot.
    'state-draft': amber.base,
    'state-published': green.base,
    'state-changed': amber.base,
    backdrop: light ? 'rgb(29 28 26 / 0.4)' : 'rgb(0 0 0 / 0.6)',
  }
}

export const SEMANTIC: Record<Scheme, Record<ColorToken, TokenRef>> = {
  light: defaults('light'),
  dark: defaults('dark'),
}

/** Shadows depend on the scheme but are not colours that the contrast test reads. */
export const SHADOWS: Record<Scheme, { 'shadow-1': string; 'shadow-2': string }> = {
  light: {
    'shadow-1': '0 1px 2px rgb(29 28 26 / 0.08)',
    'shadow-2': '0 8px 24px rgb(29 28 26 / 0.14), 0 1px 3px rgb(29 28 26 / 0.08)',
  },
  dark: {
    'shadow-1': '0 1px 2px rgb(0 0 0 / 0.4)',
    'shadow-2': '0 8px 24px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.04)',
  },
}

export const refCss = (ref: TokenRef) => (typeof ref === 'string' ? ref : `var(--vs-${ref[0]}-${ref[1]})`)

/**
 * The names `@vandracms/studio` used before M3, kept for one milestone because
 * `@vandracms/fields/studio` and outside inputs read them. Remove after M3.
 */
export const LEGACY_ALIASES: Record<string, string> = {
  muted: 'var(--vs-text-muted)',
  'accent-text': 'var(--vs-text-on-accent)',
}
