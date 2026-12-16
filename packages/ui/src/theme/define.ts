/**
 * `defineTheme`: the no-React level of customisation. A theme sets any
 * semantic token per scheme, an optional accent, radius, density, fonts,
 * the default scheme and the brand. Token names are type-checked: a typo in
 * `light` or `dark` is a type error, not a silent no-op.
 */
import { contrast, oklchCss, parseColor, type Rgb } from '../tokens/color.js'
import {
  deriveScale,
  hueOf,
  SCALES,
  type Scale,
  type ScaleName,
  type Scheme,
  scaleDeclarations,
} from '../tokens/scale.js'
import {
  COLOR_TOKENS,
  type ColorToken,
  LEGACY_ALIASES,
  refCss,
  SEMANTIC,
  SHADOWS,
  type TokenRef,
} from '../tokens/semantic.js'
import { DENSITY, type Density, FIXED, RADII, type Radius } from '../tokens/size.js'

export type SchemeSetting = 'system' | Scheme

/** Colour tokens to set for one scheme. Values are CSS colours, or `var(--vs-…)` of another token. */
export type SchemeTokens = Partial<Record<ColorToken, string>>

export interface ThemeInput {
  /**
   * A key colour. Off by default: the default theme has none, and the
   * accent tokens are the text colour. Setting one derives an accent scale
   * from its hue for both schemes, and uses the colour itself as the light
   * scheme's `--vs-accent`.
   */
  accent?: string
  radius?: Radius
  /** The density a browser starts with before anyone switches it. Compact unless set. */
  density?: Density
  /** The scheme a browser starts with. `system` follows the operating system. */
  scheme?: SchemeSetting
  /** Hide the scheme switch and always use `scheme`. */
  lockScheme?: boolean
  font?: string
  fontMono?: string
  light?: SchemeTokens
  dark?: SchemeTokens
  brand?: { name?: string; logo?: string }
}

export interface Theme extends Readonly<ThemeInput> {
  readonly kind: 'vandra.theme'
}

export function defineTheme(input: ThemeInput = {}): Theme {
  for (const scheme of ['light', 'dark'] as const) {
    for (const name of Object.keys(input[scheme] ?? {})) {
      if (!(COLOR_TOKENS as readonly string[]).includes(name))
        throw new Error(`defineTheme: "${name}" in ${scheme} is not a Vandra colour token.`)
    }
  }
  if (input.accent !== undefined) hueOf(input.accent)
  return Object.freeze({ ...input, kind: 'vandra.theme' as const })
}

export const DEFAULT_THEME: Theme = defineTheme()

export const isTheme = (value: unknown): value is Theme =>
  typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'vandra.theme'

/** The scales of one scheme, with the accent scale when the theme sets one. */
export function themeScales(theme: Theme, scheme: Scheme): Partial<Record<ScaleName | 'accent', Scale>> {
  const scales: Partial<Record<ScaleName | 'accent', Scale>> = { ...SCALES[scheme] }
  if (theme.accent) {
    const { h, c } = hueOf(theme.accent)
    scales.accent = deriveScale(h, c, scheme)
  }
  return scales
}

/** The semantic tokens of one scheme after the theme's changes, as CSS values (may contain `var()`). */
export function themeTokens(theme: Theme, scheme: Scheme): Record<ColorToken, string> {
  const out = {} as Record<ColorToken, string>
  for (const name of COLOR_TOKENS) out[name] = refCss(SEMANTIC[scheme][name] as TokenRef)
  if (theme.accent) {
    const accent = scheme === 'light' ? theme.accent : 'var(--vs-accent-9)'
    out.accent = accent
    out['accent-hover'] = 'var(--vs-accent-10)'
    out['text-on-accent'] = onColor(theme, scheme, accent)
  }
  Object.assign(out, theme[scheme])
  return out
}

/** Near-black or near-white, whichever reads better on the given colour. */
function onColor(theme: Theme, scheme: Scheme, color: string): string {
  const bg = resolveColor(theme, scheme, color)
  // Step 1 is the lightest grey in light and the darkest in dark; step 12 the other way round.
  const candidates = ['var(--vs-grey-1)', 'var(--vs-grey-12)']
  if (!bg) return candidates[0] as string
  const ratio = (c: string) => {
    const rgb = resolveColor(theme, scheme, c)
    return rgb ? contrast(rgb, bg) : 0
  }
  return ratio(candidates[0] as string) >= ratio(candidates[1] as string)
    ? (candidates[0] as string)
    : (candidates[1] as string)
}

/**
 * A colour as it will be painted: `var(--vs-…)` followed through the scales
 * and the theme's tokens. `undefined` when it cannot be worked out (a named
 * colour, a `var()` of something outside Vandra).
 */
export function resolveColor(
  theme: Theme,
  scheme: Scheme,
  value: string,
  scaleScheme: Scheme = scheme,
  depth = 0,
): Rgb | undefined {
  if (depth > 8) return undefined
  const ref = /^var\(--vs-([a-z-]+?)(?:-(\d+))?\)$/.exec(value.trim())
  if (!ref) return parseColor(value)
  const [, name, step] = ref
  if (step) {
    const scale = themeScales(theme, scaleScheme)[name as ScaleName | 'accent']
    const color = scale?.[Number(step) - 1]
    return color ? parseColor(oklchCss(color)) : undefined
  }
  const token = themeTokens(theme, scheme)[name as ColorToken]
  return token === undefined ? undefined : resolveColor(theme, scheme, token, scaleScheme, depth + 1)
}

const block = (selector: string, lines: string[]) => `${selector} {\n  ${lines.join('\n  ')}\n}`
const decl = (record: Record<string, string>) => Object.entries(record).map(([k, v]) => `--vs-${k}: ${v};`)

/** The cascade layers, in order. A project's own unlayered CSS beats all of them. */
export const LAYERS = '@layer vandra.tokens, vandra.base, vandra.components, vandra.screens;'

function schemeBlock(theme: Theme, scheme: Scheme): string[] {
  return [
    ...scaleDeclarations(themeScales(theme, scheme)),
    ...decl(themeTokens(theme, scheme)),
    ...decl(SHADOWS[scheme]),
    `color-scheme: ${scheme};`,
  ]
}

/**
 * Every token as CSS, in the `vandra.tokens` layer: fixed sizes, density,
 * radius, both schemes, and the pre-M3 aliases. The light scheme is the
 * base; the dark one applies with `data-vs-scheme="dark"` or, with no
 * attribute, when the system prefers dark. `scope` (such as `.my-theme`)
 * limits it to `.vs-root` elements that also have that class.
 */
export function tokensCss(theme: Theme = DEFAULT_THEME, scope = ''): string {
  const root = `.vs-root${scope}`
  const density = theme.density ?? 'compact'
  const fixed = {
    ...FIXED,
    ...(theme.font ? { font: theme.font } : {}),
    ...(theme.fontMono ? { 'font-mono': theme.fontMono } : {}),
  }
  const base = [
    ...decl(fixed),
    ...decl(DENSITY[density]),
    ...decl(RADII[theme.radius ?? 'md']),
    ...schemeBlock(theme, 'light'),
    ...decl(LEGACY_ALIASES),
  ]
  const dark = schemeBlock(theme, 'dark')
  return [
    LAYERS,
    '@layer vandra.tokens {',
    block(root, base),
    block(`${root}[data-vs-density="compact"]`, decl(DENSITY.compact)),
    block(`${root}[data-vs-density="comfortable"]`, decl(DENSITY.comfortable)),
    `@media (prefers-color-scheme: dark) {\n${block(`${root}:not([data-vs-scheme="light"])`, dark)}\n}`,
    block(`${root}[data-vs-scheme="dark"]`, dark),
    '}',
  ].join('\n')
}

export interface ContrastPair {
  fg: ColorToken
  bg: ColorToken
  min: number
  what: string
}

const surfaces: ColorToken[] = ['bg', 'surface', 'surface-raised', 'surface-sunken', 'field']

/** Every pair the default components draw, and the ratio WCAG 2.2 AA asks of it. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...(['text', 'text-muted', 'text-faint'] as const).flatMap((fg) =>
    surfaces.map((bg) => ({ fg, bg, min: 4.5, what: 'text' })),
  ),
  ...(['text', 'text-muted'] as const).flatMap((fg) =>
    (['hover', 'active', 'selected'] as const).map((bg) => ({
      fg,
      bg,
      min: 4.5,
      what: 'text on a hovered or selected row',
    })),
  ),
  { fg: 'text-on-accent', bg: 'accent', min: 4.5, what: 'primary button text' },
  { fg: 'text-on-accent', bg: 'accent-hover', min: 4.5, what: 'primary button text, hovered' },
  { fg: 'text-on-accent', bg: 'danger', min: 4.5, what: 'danger button text' },
  ...(['danger', 'warn', 'ok'] as const).flatMap((s) => [
    {
      fg: `${s}-text` as ColorToken,
      bg: `${s}-bg` as ColorToken,
      min: 4.5,
      what: `${s} text on its background`,
    },
    ...surfaces.map((bg) => ({ fg: s as ColorToken, bg, min: 4.5, what: `${s} as text` })),
    ...surfaces.map((bg) => ({ fg: `${s}-text` as ColorToken, bg, min: 4.5, what: `${s} text` })),
  ]),
  { fg: 'info-text', bg: 'info-bg', min: 4.5, what: 'info text on its background' },
  ...surfaces.map((bg) => ({ fg: 'border-strong' as ColorToken, bg, min: 3, what: 'control edge' })),
  ...surfaces.map((bg) => ({ fg: 'focus' as ColorToken, bg, min: 3, what: 'focus ring' })),
  ...(['surface', 'bg'] as const).map((bg) => ({
    fg: 'accent' as ColorToken,
    bg,
    min: 3,
    what: 'primary button edge',
  })),
  ...(['state-draft', 'state-published', 'state-changed'] as const).flatMap((fg) =>
    (['surface', 'surface-raised', 'selected', 'hover'] as const).map((bg) => ({
      fg,
      bg,
      min: 3,
      what: 'document state mark',
    })),
  ),
]

export interface ContrastResult extends ContrastPair {
  scheme: Scheme
  ratio: number | undefined
  ok: boolean
}

/** Measures every pair in both schemes. A pair that cannot be resolved has no ratio and is not failed. */
export function checkContrast(theme: Theme = DEFAULT_THEME): ContrastResult[] {
  const results: ContrastResult[] = []
  for (const scheme of ['light', 'dark'] as const) {
    for (const pair of CONTRAST_PAIRS) {
      const fg = resolveColor(theme, scheme, `var(--vs-${pair.fg})`)
      const bg = resolveColor(theme, scheme, `var(--vs-${pair.bg})`)
      const ratio = fg && bg ? contrast(fg, bg) : undefined
      results.push({ ...pair, scheme, ratio, ok: ratio === undefined || ratio >= pair.min })
    }
  }
  return results
}

export function contrastFailures(theme: Theme = DEFAULT_THEME): ContrastResult[] {
  return checkContrast(theme).filter((result) => !result.ok)
}

export const formatFailure = (r: ContrastResult) =>
  `${r.scheme}: --vs-${r.fg} on --vs-${r.bg} is ${r.ratio?.toFixed(2)}:1, ${r.what} needs ${r.min}:1`
