/**
 * Finding and loading a project: the config file, the local actor and the
 * plugin host every command starts from.
 */
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Actor, type AnyConfig, defineConfig, isConfig, LOCAL_ACTOR } from '@vandracms/core'
import { UsageError } from './io.js'

/** The names `vandra` looks for, in this order, in the project folder. */
export const CONFIG_FILES = [
  'vandra.config.ts',
  'vandra.config.mts',
  'vandra.config.js',
  'vandra.config.mjs',
] as const

/** Imports a config file and returns the module. Tests swap it out. */
export type ModuleImporter = (file: string) => Promise<unknown>

export interface LoadOptions {
  /** The working directory. Defaults to `process.cwd()`. */
  cwd?: string
  /** `--config`: a path to the config file, relative to `cwd`. */
  config?: string | undefined
  importModule?: ModuleImporter
}

export interface Project {
  /** The folder the config file is in. Relative paths in the config are read from here. */
  readonly dir: string
  readonly configFile: string
  readonly config: AnyConfig
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

export async function findConfig(cwd: string, explicit?: string): Promise<string> {
  if (explicit) {
    const file = path.resolve(cwd, explicit)
    if (!(await exists(file))) throw new UsageError(`There is no config file at ${file}.`)
    return file
  }
  for (const name of CONFIG_FILES) {
    const file = path.join(cwd, name)
    if (await exists(file)) return file
  }
  throw new UsageError(
    `No vandra.config.ts in ${cwd}. Run this in the project folder, or pass --config <file>.`,
  )
}

/**
 * The default importer. Bun and Deno load TypeScript themselves. On Node the
 * file goes through jiti, so a config may import `./schema` without an
 * extension and use TypeScript the Node type stripper refuses.
 */
export const importConfigModule: ModuleImporter = async (file) => {
  const runtime = globalThis as { Bun?: unknown; Deno?: unknown }
  if (runtime.Bun || runtime.Deno) return import(pathToFileURL(file).href)
  const { createJiti } = await import('jiti')
  const jiti = createJiti(pathToFileURL(file).href, { moduleCache: false, fsCache: false })
  return jiti.import(file)
}

export function configFrom(module: unknown, file: string): AnyConfig {
  const value =
    typeof module === 'object' && module !== null && 'default' in module
      ? (module as { default: unknown }).default
      : module
  if (isConfig(value)) return value
  if (typeof value === 'object' && value !== null && 'schema' in value && 'store' in value)
    return defineConfig(value as Parameters<typeof defineConfig>[0])
  throw new UsageError(
    `${path.basename(file)} must export the config as its default export: export default defineConfig({ schema, store }).`,
  )
}

/**
 * Find and load the config. The working directory moves to the config's
 * folder first, so that `fsStore({ dir: './content' })` means the same folder
 * wherever the command was started.
 */
export async function loadProject(options: LoadOptions = {}): Promise<Project> {
  const cwd = options.cwd ?? process.cwd()
  const configFile = await findConfig(cwd, options.config)
  const dir = path.dirname(configFile)
  if (process.cwd() !== dir) process.chdir(dir)
  const module = await (options.importModule ?? importConfigModule)(configFile)
  return { dir, configFile, config: configFrom(module, configFile) }
}

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 2000 }, (error, stdout) => resolve(error ? '' : stdout.trim()))
  })
}

/** `Ada Lovelace` becomes `ada-lovelace`. */
export function actorSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

/**
 * The local user, named from git config: `local:<name>` with git's
 * `user.name`. Without git or a name it is core's `local` actor.
 */
export async function localActor(
  dir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<Actor> {
  const name = env.VANDRA_USER?.trim() || (await git(['config', 'user.name'], dir))
  const slug = name ? actorSlug(name) : ''
  if (!slug) return LOCAL_ACTOR
  return Object.freeze({ id: `local:${slug}`, kind: 'person', name, claims: Object.freeze({}) }) as Actor
}
