import { describe, expect, it } from 'vitest'
import { checkContrast, contrastFailures, defineTheme, formatFailure } from '../src/theme/index.js'

/**
 * WCAG 2.2 AA for every token pair the components draw (4.5:1 text, 3:1
 * control edges, focus and state marks), in both schemes. Part of
 * `pnpm check`. `VANDRA_CONTRAST=all` prints every ratio.
 */
describe('contrast', () => {
  it('the default theme passes in light and dark', () => {
    if (process.env.VANDRA_CONTRAST === 'all')
      for (const r of checkContrast()) console.log(`${r.ok ? ' ' : 'X'} ${formatFailure(r)}`)
    expect(contrastFailures().map(formatFailure)).toEqual([])
  })

  it('measures every pair', () => {
    expect(checkContrast().every((r) => r.ratio !== undefined)).toBe(true)
  })

  it.each(['#7c3aed', '#0f766e', '#c2410c', '#2563eb', '#db2777'])(
    'a theme with accent %s still passes',
    (accent) => {
      expect(contrastFailures(defineTheme({ accent })).map(formatFailure)).toEqual([])
    },
  )

  it('reports a theme that breaks a pair', () => {
    const failures = contrastFailures(defineTheme({ light: { 'text-muted': '#bbbbbb' } }))
    expect(failures.map((f) => `${f.scheme} ${f.fg} ${f.bg}`)).toContain('light text-muted surface')
    expect(failures.every((f) => f.scheme === 'light')).toBe(true)
  })
})
