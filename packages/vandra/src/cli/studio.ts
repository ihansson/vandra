/**
 * How `vandra dev` finds the Studio. The CLI does not depend on
 * `@vandra/studio` (nothing does, spec section 11). It looks for it in the
 * project, and when it is installed loads its `serve` entry point:
 *
 * ```ts
 * // @vandra/studio/serve
 * export function createStudioServer(options: StudioServeOptions): StudioMount | Promise<StudioMount>
 * ```
 *
 * The mount answers the requests under `basePath` and returns `null` for any
 * other, which then go to the API. It may serve the prebuilt bundle, or run
 * Vite with `vandra.studio.ts` as its entry when `studioConfig` is set.
 */
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const STUDIO_PACKAGE = '@vandra/studio'
export const STUDIO_ENTRY = '@vandra/studio/serve'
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
}

export interface StudioMount {
  /** Answer a request under `basePath`, or `null` to let the API answer it. */
  handle(request: Request): Promise<Response | null>
  close?(): Promise<void>
}

export interface StudioModule {
  createStudioServer(options: StudioServeOptions): StudioMount | Promise<StudioMount>
}

/** Finds and loads the Studio for a project, or returns null. Tests swap it out. */
export type StudioLoader = (projectDir: string) => Promise<StudioModule | null>

export const loadInstalledStudio: StudioLoader = async (projectDir) => {
  const require = createRequire(path.join(projectDir, 'package.json'))
  let file: string
  try {
    file = require.resolve(STUDIO_ENTRY)
  } catch {
    return null
  }
  const module = (await import(pathToFileURL(file).href)) as Partial<StudioModule>
  if (typeof module.createStudioServer !== 'function')
    throw new Error(
      `${STUDIO_ENTRY} does not export createStudioServer. Update ${STUDIO_PACKAGE} and vandra together.`,
    )
  return module as StudioModule
}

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
<p>The Studio is not installed in this project. Add it with <code>npm install @vandra/studio</code> and restart <code>vandra dev</code>.</p>`
  if (studio) return new Response(null, { status: 302, headers: { location: `${STUDIO_BASE_PATH}/` } })
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
}
