/**
 * Tier 1, scale tokens: twelve steps per hue and scheme, in OKLCH, in the
 * Radix manner (1 and 2 backgrounds, 3 to 5 component fills, 6 to 8 borders,
 * 9 and 10 solids, 11 low-contrast text, 12 high-contrast text).
 *
 * The greys are warm and nearly colourless. There is no accent scale by
 * default (Ian, 15 December 2026: no key colour); a theme that sets `accent`
 * gets one derived from its hue with `deriveScale`.
 */
import { type Oklch, oklchCss, parseColor, rgbToOklch } from './color.js'

export type Scheme = 'light' | 'dark'
export type ScaleName = 'grey' | 'red' | 'amber' | 'green'
export type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12
export const STEPS: readonly Step[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

/** Twelve OKLCH colours, step 1 first. */
export type Scale = readonly Oklch[]

const GREY_HUE = 88
const GREY_CHROMA = [0.002, 0.003, 0.004, 0.004, 0.006, 0.008, 0.008, 0.011, 0.011, 0.01, 0.009, 0.004]

/** Grey lightness per step. Step 8 is the control edge, set for 3:1 against every surface. */
const GREY_L: Record<Scheme, readonly number[]> = {
  light: [0.997, 0.985, 0.961, 0.952, 0.937, 0.913, 0.894, 0.62, 0.56, 0.525, 0.479, 0.227],
  dark: [0.182, 0.191, 0.217, 0.255, 0.265, 0.297, 0.33, 0.55, 0.62, 0.66, 0.726, 0.94],
}

/** Lightness and chroma share for a coloured scale. Step 9 is usable as text on every surface. */
const COLOR_L: Record<Scheme, readonly number[]> = {
  light: [0.99, 0.975, 0.955, 0.935, 0.91, 0.88, 0.84, 0.77, 0.51, 0.47, 0.44, 0.28],
  dark: [0.19, 0.21, 0.245, 0.275, 0.305, 0.345, 0.4, 0.49, 0.7, 0.75, 0.82, 0.93],
}
const COLOR_C: Record<Scheme, readonly number[]> = {
  light: [0.08, 0.12, 0.2, 0.28, 0.36, 0.44, 0.55, 0.7, 1, 1, 0.9, 0.5],
  dark: [0.12, 0.15, 0.25, 0.3, 0.36, 0.44, 0.55, 0.7, 0.8, 0.8, 0.65, 0.3],
}

/** Hue and peak chroma of each status scale. Amber runs darker than a pure yellow so that its text passes. */
const HUES: Record<Exclude<ScaleName, 'grey'>, { h: number; c: number }> = {
  red: { h: 27, c: 0.19 },
  amber: { h: 68, c: 0.13 },
  green: { h: 152, c: 0.12 },
}

function grey(scheme: Scheme): Scale {
  return GREY_L[scheme].map((l, i) => ({ l, c: GREY_CHROMA[i] ?? 0, h: GREY_HUE }))
}

/** A twelve-step scale for any hue, with the lightness of the status scales. */
export function deriveScale(hue: number, chroma: number, scheme: Scheme): Scale {
  return COLOR_L[scheme].map((l, i) => ({ l, c: chroma * (COLOR_C[scheme][i] ?? 1), h: hue }))
}

/** The hue and chroma of a CSS colour, for `deriveScale`. */
export function hueOf(color: string): { h: number; c: number } {
  const rgb = parseColor(color)
  if (!rgb) throw new Error(`Not a colour Vandra can read: ${color}. Use #rrggbb, rgb() or oklch().`)
  const { h, c } = rgbToOklch(rgb)
  return { h, c: Math.max(c, 0.02) }
}

export const SCALES: Record<Scheme, Record<ScaleName, Scale>> = {
  light: {
    grey: grey('light'),
    red: deriveScale(HUES.red.h, HUES.red.c, 'light'),
    amber: deriveScale(HUES.amber.h, HUES.amber.c, 'light'),
    green: deriveScale(HUES.green.h, HUES.green.c, 'light'),
  },
  dark: {
    grey: grey('dark'),
    red: deriveScale(HUES.red.h, HUES.red.c, 'dark'),
    amber: deriveScale(HUES.amber.h, HUES.amber.c, 'dark'),
    green: deriveScale(HUES.green.h, HUES.green.c, 'dark'),
  },
}

/** `--vs-grey-1: oklch(…);` and so on, for one scheme. */
export function scaleDeclarations(scales: Partial<Record<string, Scale>>): string[] {
  const out: string[] = []
  for (const [name, scale] of Object.entries(scales)) {
    scale?.forEach((color, i) => {
      out.push(`--vs-${name}-${i + 1}: ${oklchCss(color)};`)
    })
  }
  return out
}
