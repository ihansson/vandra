import { describe, expect, it } from 'vitest'
import data from '../src/data/directory.json' with { type: 'json' }
import {
  badgeOf,
  badgeSlug,
  badgeSvg,
  kindOf,
  type PackageManifest,
  usesVandra,
} from '../src/lib/directory.js'

const manifest: PackageManifest = {
  name: 'vandra-store-redis',
  version: '1.2.0',
  keywords: ['vandra'],
  peerDependencies: { '@vandracms/core': '^1.0.0' },
}
const report = (overrides: Record<string, unknown> = {}) => ({
  format: 1,
  package: 'vandra-store-redis',
  version: '1.2.0',
  kit: '1.0.0',
  generatedAt: '2026-12-15T10:00:00.000Z',
  reports: [{ kind: 'store', name: 'redis', passed: true, apiVersion: 1 }],
  ...overrides,
})

describe('directory', () => {
  it('lists packages by the naming convention, scoped or not', () => {
    expect(kindOf('vandra-store-redis')).toBe('store')
    expect(kindOf('@acme/vandra-assets-r2')).toBe('assets')
    expect(kindOf('vandra-plugin-seo')).toBe('plugin')
    expect(kindOf('@vandracms/store-postgres')).toBe('store')
    expect(kindOf('@vandracms/auth-github')).toBe('plugin')
    expect(kindOf('@vandracms/core')).toBeUndefined()
    expect(kindOf('vandra')).toBeUndefined()
    expect(kindOf('vandra-utils')).toBeUndefined()
  })

  it('leaves out packages that do not depend on Vandra', () => {
    expect(usesVandra(manifest)).toBe(true)
    expect(usesVandra({ ...manifest, peerDependencies: {}, dependencies: { vandra: '^1.0.0' } })).toBe(true)
    expect(usesVandra({ ...manifest, peerDependencies: { react: '^19.0.0' } })).toBe(false)
  })

  it('gives the badge only for a passing report of this very version', () => {
    expect(badgeOf('store', manifest, report())).toEqual({
      status: 'passes',
      kit: '1.0.0',
      checked: '2026-12-15T10:00:00.000Z',
    })
    expect(badgeOf('store', manifest, undefined)).toEqual({ status: 'unreported' })
    expect(badgeOf('plugin', manifest, report())).toEqual({ status: 'none' })
    const failing = (file: unknown) => badgeOf('store', manifest, file).status
    expect(failing(report({ version: '1.1.0' }))).toBe('fails')
    expect(failing(report({ package: 'vandra-store-other' }))).toBe('fails')
    expect(failing(report({ format: 2 }))).toBe('fails')
    expect(failing(report({ reports: [{ kind: 'store', passed: false, apiVersion: 1 }] }))).toBe('fails')
    expect(failing(report({ reports: [{ kind: 'assets', passed: true }] }))).toBe('fails')
    expect(failing(report({ reports: [{ kind: 'store', passed: true, apiVersion: 0 }] }))).toBe('fails')
    // The kit version is drawn on the badge, so it has to be a version and nothing else.
    expect(failing(report({ kit: '1.0.0</text><script>' }))).toBe('fails')
  })

  it('draws a badge at an address made from the package name', () => {
    expect(badgeSlug('@acme/vandra-store-x')).toBe('acme--vandra-store-x')
    expect(badgeSlug('vandra-store-x')).toBe('vandra-store-x')
    const svg = badgeSvg({ status: 'passes', kit: '1.0.0', checked: '2026-12-15T10:00:00.000Z' })
    expect(svg).toMatch(
      /^<svg [^>]*aria-label="vandra kit 1\.0\.0: passes, as reported by the package itself"/,
    )
    // The badge reads "kit 1.0.0 | self-reported": nobody but the author ran the kit.
    expect(svg).toContain('>kit 1.0.0</text>')
    expect(svg).toContain('>self-reported</text>')
    expect(svg).toContain('#1a7f37')
  })

  it('has a data file the site can build from', () => {
    expect(data.entries).toBeInstanceOf(Array)
    expect(data.generatedAt === null || !Number.isNaN(Date.parse(data.generatedAt))).toBe(true)
  })
})
