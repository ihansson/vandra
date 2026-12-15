/**
 * Colour arithmetic: OKLCH to sRGB, parsing the colour forms a theme may use,
 * and WCAG 2.2 contrast. Pure functions, no DOM, so the contrast test and
 * `defineTheme`'s dev check run anywhere.
 */

export interface Rgb {
  r: number
  g: number
  b: number
  /** 0 to 1. A colour with alpha below 1 is composited over its background before contrast is measured. */
  a: number
}

export interface Oklch {
  l: number
  c: number
  h: number
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** OKLCH to gamma-encoded sRGB, clipped to the sRGB gamut. */
export function oklchToRgb({ l, c, h }: Oklch, a = 1): Rgb {
  const hr = (h * Math.PI) / 180
  const A = c * Math.cos(hr)
  const B = c * Math.sin(hr)
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B
  const s_ = l - 0.0894841775 * A - 1.291485548 * B
  const L = l_ ** 3
  const M = m_ ** 3
  const S = s_ ** 3
  const lr = 4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S
  const lg = -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S
  const lb = -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S
  const encode = (v: number) => clamp01(v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  return { r: encode(lr), g: encode(lg), b: encode(lb), a }
}

/** sRGB to OKLCH, for deriving a scale from a hex accent. */
export function rgbToOklch({ r, g, b }: Rgb): Oklch {
  const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const lr = decode(r)
  const lg = decode(g)
  const lb = decode(b)
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363288107 * lg + 0.0514459929 * lb)
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const c = Math.sqrt(A * A + B * B)
  const h = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360
  return { l: L, c, h }
}

/** `oklch(L C H)` as CSS. L is 0 to 1. */
export const oklchCss = ({ l, c, h }: Oklch, a = 1) =>
  `oklch(${round(l, 4)} ${round(c, 4)} ${round(h, 2)}${a < 1 ? ` / ${round(a, 3)}` : ''})`

const round = (value: number, places: number) => Number(value.toFixed(places))

/**
 * Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` and `oklch()`.
 * Returns `undefined` for anything else (a `var()`, a named colour), which
 * the contrast check then skips and reports as not measured.
 */
export function parseColor(input: string): Rgb | undefined {
  const value = input.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((ch) => ch + ch).join('') : hex
    if (full.length !== 6 && full.length !== 8) return undefined
    const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16) / 255
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) : 1 }
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value)?.[1]
  if (rgb) {
    const parts = rgb.split(/[\s,/]+/).filter(Boolean)
    const channel = (part: string | undefined) =>
      part === undefined
        ? 0
        : part.endsWith('%')
          ? Number.parseFloat(part) / 100
          : Number.parseFloat(part) / 255
    const alpha =
      parts[3] === undefined
        ? 1
        : parts[3].endsWith('%')
          ? Number.parseFloat(parts[3]) / 100
          : Number.parseFloat(parts[3])
    return { r: channel(parts[0]), g: channel(parts[1]), b: channel(parts[2]), a: alpha }
  }
  const ok = /^oklch\(([^)]+)\)$/.exec(value)?.[1]
  if (ok) {
    const [main, alphaPart] = ok.split('/')
    const parts = (main ?? '').trim().split(/\s+/)
    const l = parts[0]?.endsWith('%') ? Number.parseFloat(parts[0]) / 100 : Number.parseFloat(parts[0] ?? '0')
    const alpha = alphaPart === undefined ? 1 : Number.parseFloat(alphaPart)
    return oklchToRgb(
      { l, c: Number.parseFloat(parts[1] ?? '0'), h: Number.parseFloat(parts[2] ?? '0') },
      alpha,
    )
  }
  return undefined
}

export function toHex({ r, g, b }: Rgb): string {
  const part = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

/** A translucent colour painted over an opaque one. */
export function composite(top: Rgb, bottom: Rgb): Rgb {
  const a = top.a
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  }
}

/** WCAG 2.x relative luminance. */
export function luminance({ r, g, b }: Rgb): number {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG 2.x contrast ratio, 1 to 21. A translucent foreground is composited over the background first. */
export function contrast(foreground: Rgb, background: Rgb): number {
  const fg = foreground.a < 1 ? composite(foreground, background) : foreground
  const a = luminance(fg)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
