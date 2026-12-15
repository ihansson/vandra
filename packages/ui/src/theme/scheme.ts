/**
 * Scheme and density, stored per browser. The scheme has three states:
 * `system` (no attribute, the operating system decides), `light` and
 * `dark`. `schemeBootstrap` is a script for the HTML head that sets the
 * attribute and the page background before the first paint, so a dark
 * Studio never flashes white while it loads.
 */

import { toHex } from '../tokens/color.js'
import type { Scheme } from '../tokens/scale.js'
import type { Density } from '../tokens/size.js'
import { DEFAULT_THEME, resolveColor, type SchemeSetting, type Theme } from './define.js'

export const STORAGE_KEYS = { scheme: 'vandra.scheme', density: 'vandra.density' } as const

const SCHEMES: readonly SchemeSetting[] = ['system', 'light', 'dark']
const DENSITIES: readonly Density[] = ['compact', 'comfortable']

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

export function readScheme(theme: Theme = DEFAULT_THEME): SchemeSetting {
  if (theme.lockScheme) return theme.scheme ?? 'system'
  const stored = storage()?.getItem(STORAGE_KEYS.scheme)
  return SCHEMES.includes(stored as SchemeSetting) ? (stored as SchemeSetting) : (theme.scheme ?? 'system')
}

export function writeScheme(scheme: SchemeSetting) {
  storage()?.setItem(STORAGE_KEYS.scheme, scheme)
}

export function readDensity(theme: Theme = DEFAULT_THEME): Density {
  const stored = storage()?.getItem(STORAGE_KEYS.density)
  return DENSITIES.includes(stored as Density) ? (stored as Density) : (theme.density ?? 'compact')
}

export function writeDensity(density: Density) {
  storage()?.setItem(STORAGE_KEYS.density, density)
}

/** What `system` means right now. */
export function systemScheme(): Scheme {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

/** The background of each scheme as a hex colour, for the page behind the Studio before it renders. */
export function pageBackgrounds(theme: Theme = DEFAULT_THEME): Record<Scheme, string> {
  const bg = (scheme: Scheme) => {
    const rgb = resolveColor(theme, scheme, 'var(--vs-bg)')
    return rgb ? toHex(rgb) : scheme === 'dark' ? '#121211' : '#f3f2ef'
  }
  return { light: bg('light'), dark: bg('dark') }
}

/**
 * CSS for `<html>` before the Studio renders: the page background and
 * `color-scheme` of whichever scheme applies. Put it, with
 * `schemeBootstrap`, in the head of the page that hosts the Studio.
 */
export function schemeHeadCss(theme: Theme = DEFAULT_THEME): string {
  const { light, dark } = pageBackgrounds(theme)
  return [
    `html { background: ${light}; color-scheme: light; }`,
    `@media (prefers-color-scheme: dark) { html:not([data-vs-scheme="light"]) { background: ${dark}; color-scheme: dark; } }`,
    `html[data-vs-scheme="dark"] { background: ${dark}; color-scheme: dark; }`,
  ].join('\n')
}

/**
 * A script (no surrounding tag) that copies the stored scheme and density
 * onto `<html>` as `data-vs-scheme` and `data-vs-density`. It is a few
 * hundred bytes, reads only local storage, and never throws.
 */
export function schemeBootstrap(theme: Theme = DEFAULT_THEME): string {
  const fixed = theme.lockScheme ? JSON.stringify(theme.scheme ?? 'system') : 'null'
  const fallback = JSON.stringify(theme.scheme ?? 'system')
  const density = JSON.stringify(theme.density ?? 'compact')
  return `(function(){try{var d=document.documentElement,s=window.localStorage,f=${fixed},v=f||s.getItem(${JSON.stringify(STORAGE_KEYS.scheme)})||${fallback},n=s.getItem(${JSON.stringify(STORAGE_KEYS.density)})||${density};if(v==="light"||v==="dark")d.setAttribute("data-vs-scheme",v);else d.removeAttribute("data-vs-scheme");if(n==="compact"||n==="comfortable")d.setAttribute("data-vs-density",n)}catch(e){}})();`
}

/** The script and style together, as HTML for the head. */
export function schemeHead(theme: Theme = DEFAULT_THEME): string {
  return `<script>${schemeBootstrap(theme)}</script>\n<style>${schemeHeadCss(theme)}</style>`
}
