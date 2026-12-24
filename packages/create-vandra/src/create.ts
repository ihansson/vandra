/**
 * Writing a new project: copy the base template and the starter's template,
 * then write package.json, .gitignore, .mcp.json and the README.
 */
import { readFileSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type StarterName,
  starters,
  VANDRA_DEPENDENCIES,
  VANDRA_DEV_DEPENDENCIES,
  type VandraPackage,
} from './starters.js'

const here = path.dirname(fileURLToPath(import.meta.url))
/** `templates/` beside `src/` or `dist/`. */
export const TEMPLATES_DIR = path.resolve(here, '..', 'templates')

/** create-vandra's own version, which every Vandra package of the project gets. */
export const VERSION: string = (
  JSON.parse(readFileSync(path.resolve(here, '..', 'package.json'), 'utf8')) as { version: string }
).version

/**
 * Files npm would drop or rename when publishing the templates are stored
 * with a leading underscore and renamed on the way out.
 */
const RENAMES: Record<string, string> = {
  _gitignore: '.gitignore',
  '_mcp.json': '.mcp.json',
  '_env.d.ts': 'env.d.ts',
}

/** Names that may already be in the target folder. */
const ALLOWED_EXISTING = new Set(['.git', '.DS_Store', '.idea', '.vscode', 'LICENSE', 'Thumbs.db'])

export interface CreateOptions {
  /** The folder to create. It may exist if it is empty. */
  dir: string
  starter: StarterName
  /** The package name. Defaults to the folder name, made valid. */
  name?: string
  /**
   * The version range written for each Vandra package. Defaults to
   * `^<create-vandra's version>`. Contributors point it at a checkout with
   * `--link`, so a project can be made before anything is published.
   */
  vandraSpec?: (name: VandraPackage) => string
  /**
   * The checkout the Vandra packages are linked from, with `--link`. A
   * Next.js project then gets a `turbopack.root` that holds both folders,
   * since Turbopack refuses to read packages from outside its root.
   */
  linkedCheckout?: string
  /** More names that may already be in `dir` and are left alone, such as `node_modules`. */
  allowExisting?: readonly string[]
}

export interface CreateResult {
  dir: string
  name: string
  starter: StarterName
  /** Every file written, relative to `dir`, sorted. */
  files: string[]
}

export class CreateError extends Error {
  override name = 'CreateError'
}

/** `My Site!` becomes `my-site`. */
export function packageName(input: string): string {
  const name = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[-]+$/g, '')
    .slice(0, 214)
  return name || 'my-site'
}

/** The entries already in `dir`, or null when it does not exist. Throws when any would be overwritten. */
async function assertEmpty(dir: string, allowed: ReadonlySet<string>): Promise<string[] | null> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const blocking = entries.filter((entry) => !ALLOWED_EXISTING.has(entry) && !allowed.has(entry))
  if (blocking.length > 0)
    throw new CreateError(
      `${dir} is not empty (${blocking.slice(0, 3).join(', ')}${blocking.length > 3 ? ', ...' : ''}). Choose a new folder.`,
    )
  return entries
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await listFiles(path.join(dir, entry.name), rel)))
    else out.push(rel)
  }
  return out
}

async function copyTemplate(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, errorOnExist: false, force: true })
  for (const file of await listFiles(to)) {
    const base = path.basename(file)
    const renamed = RENAMES[base]
    if (renamed) await rename(path.join(to, file), path.join(to, path.dirname(file), renamed))
  }
}

export function packageJson(options: {
  name: string
  starter: StarterName
  vandraSpec: (name: VandraPackage) => string
}): Record<string, unknown> {
  const starter = starters[options.starter]
  const sorted = (record: Record<string, string>) =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)))
  return {
    name: options.name,
    version: '0.0.0',
    private: true,
    type: 'module',
    scripts: starter.scripts,
    dependencies: sorted({
      ...Object.fromEntries(
        [...VANDRA_DEPENDENCIES, ...starter.vandra].map((name) => [name, options.vandraSpec(name)]),
      ),
      ...starter.dependencies,
    }),
    devDependencies: sorted({
      ...Object.fromEntries(VANDRA_DEV_DEPENDENCIES.map((name) => [name, options.vandraSpec(name)])),
      ...starter.devDependencies,
    }),
  }
}

const LAYOUT: Record<StarterName, string> = {
  next: 'The site is a Next.js app in `src/`. `src/lib/vandra.ts` reads the content, and `npm run build` writes a static site to `out/`.',
  astro:
    'The site is an Astro project in `src/`. `src/lib/vandra.ts` reads the content, and `npm run build` writes a static site to `dist/`.',
  none: 'There is no frontend. `scripts/pages.ts` shows how to read the content from code with `@vandracms/client`.',
}

function readmeText(template: string, name: string, starter: StarterName): string {
  const site = starters[starter].devScript
  const run = [
    '```sh',
    'npm run studio   # the Studio and API on http://127.0.0.1:4321',
    ...(site ? ['npm run dev      # the site on http://localhost:3000, in a second terminal'] : []),
    ...(site ? ['npm run build    # vandra check, then a static build'] : []),
    '```',
  ].join('\n')
  return template
    .replaceAll('{{name}}', name)
    .replaceAll('{{run}}', run)
    .replaceAll('{{layout}}', LAYOUT[starter])
    .replaceAll('{{check}}', 'npm run check')
}

/** The deepest folder that holds every one of `dirs`. */
export function commonAncestor(...dirs: string[]): string {
  const split = dirs.map((dir) => path.resolve(dir).split(path.sep))
  const first = split[0] ?? []
  let length = 0
  while (length < first.length && split.every((parts) => parts[length] === first[length])) length++
  return first.slice(0, length).join(path.sep) || path.sep
}

/**
 * Adds `turbopack: { root }` to the starter's next.config.ts, for a project
 * linked to a checkout. Turbopack reads no file outside its root, and the
 * linked packages resolve to the checkout, so the root is the folder that
 * holds both the project and the checkout.
 */
export function withTurbopackRoot(config: string, projectDir: string, checkout: string): string {
  const root = commonAncestor(projectDir, checkout)
  const marker = '  images: { unoptimized: true },\n'
  if (!config.includes(marker))
    throw new CreateError('The Next.js template no longer has the line --link expects.')
  return config.replace(
    marker,
    `${marker}  // Written by create-vandra --link: the Vandra packages are linked from ${checkout},\n` +
      `  // outside this folder, and Turbopack reads nothing outside its root.\n` +
      `  turbopack: { root: '${root.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}' },\n`,
  )
}

export async function createProject(options: CreateOptions): Promise<CreateResult> {
  const dir = path.resolve(options.dir)
  const starter = starters[options.starter]
  if (!starter) throw new CreateError(`There is no starter called "${options.starter}".`)
  const name = packageName(options.name ?? path.basename(dir))
  const vandraSpec = options.vandraSpec ?? (() => `^${VERSION}`)

  const existing = await assertEmpty(dir, new Set(options.allowExisting ?? []))
  await mkdir(dir, { recursive: true })
  try {
    await copyTemplate(path.join(TEMPLATES_DIR, 'base'), dir)
    await copyTemplate(path.join(TEMPLATES_DIR, starter.name), dir)

    const ignore = await readFile(path.join(dir, '.gitignore'), 'utf8')
    const extra = starter.ignore.length ? `\n# ${starter.label}\n${starter.ignore.join('\n')}\n` : ''
    await writeFile(path.join(dir, '.gitignore'), ignore + extra)

    await writeFile(
      path.join(dir, 'package.json'),
      `${JSON.stringify(packageJson({ name, starter: starter.name, vandraSpec }), null, 2)}\n`,
    )

    const readme = path.join(dir, 'README.md')
    await writeFile(readme, readmeText(await readFile(readme, 'utf8'), name, starter.name))

    if (options.linkedCheckout && starter.name === 'next') {
      const config = path.join(dir, 'next.config.ts')
      await writeFile(config, withTurbopackRoot(await readFile(config, 'utf8'), dir, options.linkedCheckout))
    }
  } catch (error) {
    // Leave nothing half-made behind, and nothing that was there before touched.
    if (existing === null) await rm(dir, { recursive: true, force: true })
    else
      for (const entry of await readdir(dir))
        if (!existing.includes(entry)) await rm(path.join(dir, entry), { recursive: true, force: true })
    throw error
  }

  return { dir, name, starter: starter.name, files: (await listFiles(dir)).sort() }
}
