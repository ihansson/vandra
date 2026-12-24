/**
 * The community directory (spec section 11): packages on npm with the
 * `vandra` keyword, and a badge for connectors whose `conformance.json` says
 * they pass the conformance kit. The report is the package's own word: the
 * directory does not run the kit, and the badge says so ("self-reported").
 * `scripts/directory.ts` fetches; everything
 * that decides what is listed and what badge it gets is here, so it is tested
 * without the network.
 */
import { STORE_API_VERSION } from '@vandracms/core'

export type Kind = 'store' | 'assets' | 'plugin'

/**
 * - `passes`: the package's `conformance.json`, for the listed version, says every check passed.
 *   Nobody but the author has checked that, so it is shown as "self-reported".
 * - `fails`: it has one, and some check failed or it does not fit the package.
 * - `unreported`: a connector with no `conformance.json`.
 * - `none`: plugins have no conformance kit, so no badge.
 */
export type Badge =
  | { status: 'passes'; kit: string; checked: string }
  | { status: 'fails'; reason: string }
  | { status: 'unreported' }
  | { status: 'none' }

export interface DirectoryEntry {
  name: string
  version: string
  description: string
  kind: Kind
  /** Published under `@vandracms/`. */
  firstParty: boolean
  /** When this version was published, as an ISO time. */
  published?: string
  homepage?: string
  badge: Badge
}

export interface DirectoryData {
  /** When the list was last fetched, or `null` before it ever was. */
  generatedAt: string | null
  entries: DirectoryEntry[]
}

/** What the npm registry gives for one version of a package. */
export interface PackageManifest {
  name: string
  version: string
  description?: string
  keywords?: string[]
  homepage?: string
  deprecated?: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/**
 * The kind of package, from its name (spec section 08): `vandra-store-*`,
 * `vandra-assets-*` and `vandra-plugin-*`, with or without a scope, and
 * `@vandracms/store-*`, `@vandracms/assets-*` and the other first-party plugins.
 * Anything else is not listed.
 */
export function kindOf(name: string): Kind | undefined {
  const first = /^@vandracms\/([a-z0-9-]+)$/.exec(name)?.[1]
  if (first) {
    if (first.startsWith('store-')) return 'store'
    if (first.startsWith('assets-')) return 'assets'
    // The CLI, core, the client, the server, the Studio and the kit are not plugins.
    const notPlugins = ['core', 'client', 'server', 'studio', 'ui', 'connector-testkit', 'mcp']
    return notPlugins.includes(first) ? undefined : 'plugin'
  }
  const own = /^(?:@[a-z0-9][a-z0-9._-]*\/)?vandra-(store|assets|plugin)-[a-z0-9][a-z0-9._-]*$/.exec(
    name,
  )?.[1]
  return own === 'store' || own === 'assets' || own === 'plugin' ? own : undefined
}

/** A package is listed only if it depends on Vandra, so an unrelated package with the keyword is left out. */
export function usesVandra(manifest: PackageManifest): boolean {
  const deps = { ...manifest.dependencies, ...manifest.peerDependencies }
  return 'vandra' in deps || '@vandracms/core' in deps
}

/** Check a package's `conformance.json` against the package it came with. */
export function badgeOf(kind: Kind, manifest: PackageManifest, file: unknown): Badge {
  if (kind === 'plugin') return { status: 'none' }
  if (file === undefined || file === null) return { status: 'unreported' }
  const fails = (reason: string): Badge => ({ status: 'fails', reason })
  const report = file as {
    format?: unknown
    package?: unknown
    version?: unknown
    kit?: unknown
    generatedAt?: unknown
    reports?: Array<{ kind?: unknown; passed?: unknown; apiVersion?: unknown }>
  }
  if (typeof file !== 'object' || report.format !== 1) return fails('conformance.json is not format 1.')
  if (report.package !== manifest.name) return fails('conformance.json names another package.')
  if (report.version !== manifest.version)
    return fails(`conformance.json is for version ${String(report.version)}, not ${manifest.version}.`)
  if (typeof report.kit !== 'string' || typeof report.generatedAt !== 'string')
    return fails('conformance.json does not say which kit ran or when.')
  // The version is drawn on the badge, and the file is whatever the package's author wrote.
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,40})?$/.test(report.kit))
    return fails('conformance.json names a kit version that is not a version.')
  const reports = Array.isArray(report.reports) ? report.reports : []
  const own = reports.filter((entry) => entry.kind === kind)
  if (own.length === 0)
    return fails(`conformance.json has no ${kind === 'store' ? 'store' : 'asset store'} report.`)
  if (reports.some((entry) => entry.passed !== true)) return fails('Some conformance checks failed.')
  if (kind === 'store' && own.some((entry) => entry.apiVersion !== STORE_API_VERSION))
    return fails(`The store is not on store API version ${STORE_API_VERSION}.`)
  return { status: 'passes', kit: report.kit, checked: report.generatedAt }
}

/** The badge's address under `/directory/badge/`: `@acme/vandra-store-x` becomes `acme--vandra-store-x`. */
export function badgeSlug(name: string): string {
  return name.replace(/^@/, '').replace('/', '--')
}

const BADGE_TEXT: Record<Badge['status'], { text: string; colour: string }> = {
  passes: { text: 'self-reported', colour: '#1a7f37' },
  fails: { text: 'fails', colour: '#cf222e' },
  unreported: { text: 'not reported', colour: '#6e7781' },
  none: { text: 'no kit', colour: '#6e7781' },
}

/** A badge for a README, in the usual two-part shape: "kit 1.0.0 | self-reported". */
export function badgeSvg(badge: Badge): string {
  // A passing badge names the kit version the package says it ran.
  const label = badge.status === 'passes' ? `kit ${badge.kit}` : 'vandra kit'
  const { text, colour } = BADGE_TEXT[badge.status]
  // Verdana 11px is about 6.5 px a character; the badge only needs to be close.
  const width = (s: string) => Math.round(s.length * 6.5) + 12
  const left = width(label)
  const right = width(text)
  const total = left + right
  const title =
    badge.status === 'passes'
      ? `vandra kit ${badge.kit}: passes, as reported by the package itself`
      : `${label}: ${text}`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<rect width="${left}" height="20" fill="#555"/>`,
    `<rect x="${left}" width="${right}" height="20" fill="${colour}"/>`,
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">`,
    `<text x="${left / 2}" y="14">${label}</text>`,
    `<text x="${left + right / 2}" y="14">${text}</text>`,
    '</g></svg>',
  ].join('')
}

/** Listed connectors first, then plugins; first-party before community; then by name. */
export function sortEntries(entries: DirectoryEntry[]): DirectoryEntry[] {
  const order: Record<Kind, number> = { store: 0, assets: 1, plugin: 2 }
  return [...entries].sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      Number(b.firstParty) - Number(a.firstParty) ||
      a.name.localeCompare(b.name),
  )
}
