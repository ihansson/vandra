import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { COMPONENT_CSS } from '../src/styles.js'
import {
  COLOR_TOKENS,
  DEFAULT_THEME,
  defineTheme,
  LEGACY_ALIASES,
  resolveColor,
  schemeBootstrap,
  schemeHeadCss,
  toHex,
  tokensCss,
} from '../src/theme/index.js'

describe('defineTheme', () => {
  it('refuses a token name that does not exist', () => {
    // @ts-expect-error: not a token
    expect(() => defineTheme({ light: { backgroundd: '#fff' } })).toThrow(/not a Vandra colour token/)
  })

  it('refuses an accent it cannot read', () => {
    expect(() => defineTheme({ accent: 'cornflower' })).toThrow(/Not a colour/)
  })

  it('has no key colour by default: the accent is the text colour', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const accent = resolveColor(DEFAULT_THEME, scheme, 'var(--vs-accent)')
      const text = resolveColor(DEFAULT_THEME, scheme, 'var(--vs-text)')
      expect(accent && toHex(accent)).toBe(text && toHex(text))
    }
  })

  it('primary is near-black on light and near-white on dark', () => {
    const light = resolveColor(DEFAULT_THEME, 'light', 'var(--vs-accent)')!
    const dark = resolveColor(DEFAULT_THEME, 'dark', 'var(--vs-accent)')!
    expect(light.r + light.g + light.b).toBeLessThan(0.6)
    expect(dark.r + dark.g + dark.b).toBeGreaterThan(2.6)
  })

  it('an accent theme uses the colour itself in light and derives dark', () => {
    const theme = defineTheme({ accent: '#7c3aed' })
    expect(toHex(resolveColor(theme, 'light', 'var(--vs-accent)')!)).toBe('#7c3aed')
    expect(tokensCss(theme)).toContain('--vs-accent-9:')
    expect(tokensCss(DEFAULT_THEME)).not.toContain('--vs-accent-9:')
  })

  it('a token set for one scheme leaves the other alone', () => {
    const theme = defineTheme({ light: { bg: '#ffffff' } })
    expect(toHex(resolveColor(theme, 'light', 'var(--vs-bg)')!)).toBe('#ffffff')
    expect(toHex(resolveColor(theme, 'dark', 'var(--vs-bg)')!)).toBe(
      toHex(resolveColor(DEFAULT_THEME, 'dark', 'var(--vs-bg)')!),
    )
  })
})

describe('token CSS', () => {
  const css = tokensCss()

  it('declares the layers so a project stylesheet wins without !important', () => {
    expect(css.startsWith('@layer vandra.tokens, vandra.base, vandra.components, vandra.screens;')).toBe(true)
    expect(COMPONENT_CSS).toContain('@layer vandra.base {')
    expect(COMPONENT_CSS).toContain('@layer vandra.components {')
  })

  it('declares every colour token, both schemes and both densities', () => {
    for (const name of COLOR_TOKENS) expect(css).toContain(`--vs-${name}:`)
    for (const name of Object.keys(LEGACY_ALIASES)) expect(css).toContain(`--vs-${name}:`)
    expect(css).toContain('.vs-root[data-vs-scheme="dark"]')
    expect(css).toContain('@media (prefers-color-scheme: dark)')
    expect(css).toContain('.vs-root[data-vs-density="comfortable"]')
    expect(css).toMatch(/--vs-control-h: 28px;/)
  })

  it('components name no raw colour, only tokens', () => {
    const raw =
      COMPONENT_CSS.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![-\w])(white|black)(?![-\w])/gi) ?? []
    expect(raw).toEqual([])
  })
})

describe('scheme bootstrap', () => {
  function run(stored: Record<string, string>, theme = DEFAULT_THEME) {
    const attrs = new Map<string, string>()
    const document = {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
    }
    const window = { localStorage: { getItem: (k: string) => stored[k] ?? null } }
    runInNewContext(schemeBootstrap(theme), { document, window })
    return Object.fromEntries(attrs)
  }

  it('applies the stored scheme and density before React runs', () => {
    expect(run({ 'vandra.scheme': 'dark', 'vandra.density': 'comfortable' })).toEqual({
      'data-vs-scheme': 'dark',
      'data-vs-density': 'comfortable',
    })
  })

  it('leaves system to the media query, with compact as the default density', () => {
    expect(run({})).toEqual({ 'data-vs-density': 'compact' })
  })

  it('a locked theme ignores what is stored', () => {
    expect(run({ 'vandra.scheme': 'dark' }, defineTheme({ scheme: 'light', lockScheme: true }))).toEqual({
      'data-vs-scheme': 'light',
      'data-vs-density': 'compact',
    })
  })

  it('never throws, even without storage', () => {
    expect(() => runInNewContext(schemeBootstrap(), { document: {}, window: {} })).not.toThrow()
  })

  it('paints the page background of each scheme', () => {
    const css = schemeHeadCss()
    expect(css).toMatch(/html \{ background: #[0-9a-f]{6}; color-scheme: light; \}/)
    expect(css).toMatch(/html\[data-vs-scheme="dark"\] \{ background: #[0-9a-f]{6}; color-scheme: dark; \}/)
  })
})
