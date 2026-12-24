import { readFile, writeFile } from 'node:fs/promises'
import {
  type ConformanceReport,
  checkAssetStore,
  checkStore,
  type Factory,
} from '@vandracms/connector-testkit/checks'
import type { AssetStore, DocumentStore } from '@vandracms/core'

/** `conformance.json`, format 1: what the directory reads to give a package its badge. */
export interface ConformanceFile {
  format: 1
  package: string
  version: string
  /** The version of `@vandracms/connector-testkit` that ran the checks. */
  kit: string
  generatedAt: string
  reports: ConformanceEntry[]
}

export interface ConformanceEntry {
  kind: 'store' | 'assets'
  /** The store's `name`. */
  name: string
  passed: boolean
  /** The document store's `apiVersion`. */
  apiVersion?: number
  capabilities: Record<string, boolean>
  counts: { pass: number; fail: number; skip: number }
  failures: Array<{ id: string; title: string; error?: string }>
}

function entry(
  kind: ConformanceEntry['kind'],
  report: ConformanceReport,
  store: DocumentStore | AssetStore,
): ConformanceEntry {
  const count = (status: string) => report.outcomes.filter((outcome) => outcome.status === status).length
  return {
    kind,
    name: report.store,
    passed: report.passed,
    ...('apiVersion' in store ? { apiVersion: store.apiVersion } : {}),
    capabilities: { ...store.capabilities },
    counts: { pass: count('pass'), fail: count('fail'), skip: count('skip') },
    failures: report.outcomes
      .filter((outcome) => outcome.status === 'fail')
      .map(({ id, title, error }) => ({ id, title, ...(error ? { error } : {}) })),
  }
}

export interface ConformanceInput {
  /** The package's own `package.json`, for its name and version. */
  pkg: { name: string; version: string }
  /** The kit's version, as installed. */
  kit: string
  stores?: Array<Factory<DocumentStore>>
  assets?: Array<Factory<AssetStore>>
  now?: () => Date
}

/** Run the kit on every store and asset store the package exports, and say how it went. */
export async function conformanceFile(input: ConformanceInput): Promise<ConformanceFile> {
  const reports: ConformanceEntry[] = []
  for (const factory of input.stores ?? []) {
    const probe = await factory()
    await probe.close?.()
    reports.push(entry('store', await checkStore(factory), probe))
  }
  for (const factory of input.assets ?? [])
    reports.push(entry('assets', await checkAssetStore(factory), await factory()))
  return {
    format: 1,
    package: input.pkg.name,
    version: input.pkg.version,
    kit: input.kit,
    generatedAt: (input.now?.() ?? new Date()).toISOString(),
    reports,
  }
}

/** Write `conformance.json` beside `package.json`, reading both versions from disk. */
export async function writeConformance(input: Omit<ConformanceInput, 'pkg' | 'kit'>, dir = '.') {
  const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
  const pkg = await json(`${dir}/package.json`)
  const kit = (await json(`${dir}/node_modules/@vandracms/connector-testkit/package.json`)).version
  const file = await conformanceFile({ ...input, pkg, kit })
  await writeFile(`${dir}/conformance.json`, `${JSON.stringify(file, null, 2)}\n`)
  return file
}
