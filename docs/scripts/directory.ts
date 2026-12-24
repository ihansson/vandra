/**
 * Refresh the community directory from npm: `pnpm --filter vandra-docs directory`.
 * It writes src/data/directory.json, which the site builds from, so a build
 * never needs the network and the list changes only in a reviewed commit.
 */
import { writeFile } from 'node:fs/promises'
import {
  badgeOf,
  type DirectoryEntry,
  kindOf,
  type PackageManifest,
  sortEntries,
  usesVandra,
} from '../src/lib/directory.ts'

const REGISTRY = 'https://registry.npmjs.org'
const CDN = 'https://cdn.jsdelivr.net/npm'
const OUT = new URL('../src/data/directory.json', import.meta.url)

async function json(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

/** Every package name with the `vandra` keyword, 250 at a time. */
async function search(): Promise<string[]> {
  const names: string[] = []
  for (let from = 0; ; from += 250) {
    const page = (await json(`${REGISTRY}/-/v1/search?text=keywords:vandra&size=250&from=${from}`)) as {
      objects: Array<{ package: { name: string } }>
      total: number
    }
    names.push(...page.objects.map((object) => object.package.name))
    if (page.objects.length === 0 || names.length >= page.total) return names
  }
}

const entries: DirectoryEntry[] = []
for (const name of await search()) {
  const kind = kindOf(name)
  if (!kind) continue
  const packument = (await json(`${REGISTRY}/${name.replace('/', '%2f')}`)) as
    | {
        'dist-tags'?: { latest?: string }
        versions?: Record<string, PackageManifest>
        time?: Record<string, string>
      }
    | undefined
  const version = packument?.['dist-tags']?.latest
  const manifest = version ? packument?.versions?.[version] : undefined
  if (!version || !manifest || manifest.deprecated || !manifest.keywords?.includes('vandra')) continue
  if (!usesVandra(manifest) && !name.startsWith('@vandracms/')) continue
  const conformance = kind === 'plugin' ? undefined : await json(`${CDN}/${name}@${version}/conformance.json`)
  const published = packument?.time?.[version]
  entries.push({
    name,
    version,
    description: manifest.description ?? '',
    kind,
    firstParty: name.startsWith('@vandracms/'),
    ...(published ? { published } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    badge: badgeOf(kind, manifest, conformance),
  })
}

const data = { generatedAt: new Date().toISOString(), entries: sortEntries(entries) }
await writeFile(OUT, `${JSON.stringify(data, null, 2)}\n`)
console.log(`${entries.length} packages listed in src/data/directory.json`)
