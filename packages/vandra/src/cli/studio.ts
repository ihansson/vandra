/**
 * How `vandra dev` finds the Studio. The CLI does not depend on
 * `@vandracms/studio` (nothing does, spec section 11). It looks for it in the
 * project, and when it is installed loads its `serve` entry point:
 *
 * ```ts
 * // @vandracms/studio/serve
 * export function createStudioServer(options: StudioServeOptions): StudioMount | Promise<StudioMount>
 * ```
 *
 * The mount answers the requests under `basePath` and returns `null` for any
 * other, which then go to the API. It serves the prebuilt bundle, or builds
 * the Studio with Vite from `vandra.studio.ts` when `studioConfig` is set:
 * in watch mode for `vandra dev`, once for `vandra start`.
 *
 * `vandra build` loads `@vandracms/studio/build` the same way and calls
 * `buildStudio({ projectDir, studioConfig, outDir })`.
 */
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const STUDIO_PACKAGE = '@vandracms/studio'
export const STUDIO_ENTRY = '@vandracms/studio/serve'
export const STUDIO_BASE_PATH = '/studio'

export interface StudioServeOptions {
  /** Where the Studio is served, `/studio`. Requests under it go to the mount first. */
  basePath: string
  /** Where the API is mounted, relative to the same origin: `/`. Its routes are under `/v1/`. */
  apiBasePath: string
  /** The project folder. */
  projectDir: string
  /** The absolute path of `vandra.studio.ts` when the project has one, for a Studio build with plugins. */
  studioConfig?: string
  /** With `studioConfig`: build again on every change and reload open pages. `vandra dev` sets it. */
  watch?: boolean
}

export interface StudioMount {
  /** Answer a request under `basePath`, or `null` to let the API answer it. */
  handle(request: Request): Promise<Response | null>
  close?(): Promise<void>
}

export interface StudioModule {
  createStudioServer(options: StudioServeOptions): StudioMount | Promise<StudioMount>
}

export const STUDIO_BUILD_ENTRY = '@vandracms/studio/build'

export interface StudioBuildModule {
  buildStudio(options: {
    projectDir: string
    studioConfig?: string
    outDir: string
  }): Promise<{ first: { ms: number; error?: Error }; close(): Promise<void> }>
}

/** Finds and loads the Studio for a project, or returns null. Tests swap it out. */
export type StudioLoader = (projectDir: string) => Promise<StudioModule | null>

/** Finds and loads the Studio's build entry for a project, or returns null. Tests swap it out. */
export type StudioBuildLoader = (projectDir: string) => Promise<StudioBuildModule | null>

async function loadFromProject<T>(
  projectDir: string,
  entry: string,
  name: keyof T & string,
): Promise<T | null> {
  const require = createRequire(path.join(projectDir, 'package.json'))
  let file: string
  try {
    file = require.resolve(entry)
  } catch {
    return null
  }
  const module = (await import(pathToFileURL(file).href)) as Partial<T>
  if (typeof module[name] !== 'function')
    throw new Error(`${entry} does not export ${name}. Update ${STUDIO_PACKAGE} and vandra together.`)
  return module as T
}

export const loadInstalledStudio: StudioLoader = (projectDir) =>
  loadFromProject<StudioModule>(projectDir, STUDIO_ENTRY, 'createStudioServer')

export const loadInstalledStudioBuild: StudioBuildLoader = (projectDir) =>
  loadFromProject<StudioBuildModule>(projectDir, STUDIO_BUILD_ENTRY, 'buildStudio')

export async function studioConfigFile(projectDir: string): Promise<string | undefined> {
  for (const name of ['vandra.studio.ts', 'vandra.studio.tsx']) {
    const file = path.join(projectDir, name)
    try {
      await access(file)
      return file
    } catch {}
  }
  return undefined
}

/** The page at `/` when the Studio is not installed, so the address printed by `vandra dev` shows something useful. */
export function welcomePage(studio: boolean): Response {
  const body = studio
    ? ''
    : `<!doctype html><meta charset="utf-8"><title>Vandra</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem}code{background:#f2f2f2;padding:0 .25em}</style>
<h1>Vandra is running</h1>
<p>The API is at <code>/v1/</code>: every operation is <code>POST /v1/op/&lt;name&gt;</code>, and content can be read with <code>GET /v1/query</code>.</p>
<p>The Studio is not installed in this project. Add it with <code>npm install @vandracms/studio</code> and restart <code>vandra dev</code>.</p>`
  if (studio) return new Response(null, { status: 302, headers: { location: `${STUDIO_BASE_PATH}/` } })
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
}
