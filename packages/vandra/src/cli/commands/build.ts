/**
 * `vandra build` (spec section 11): build the Studio to static files, with
 * the project's Studio plugins when it has a `vandra.studio.ts`, for hosting
 * anywhere. Without one, the prebuilt Studio is copied as it ships.
 *
 * The built page talks to its own origin unless `--api` names the server,
 * which is then written into the page as `<meta name="vandra-api">`, the
 * same tag `vandra dev` and `vandra start` add when they serve it.
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Failed, type Io, UsageError } from '../io.js'
import type { Project } from '../project.js'
import {
  loadInstalledStudioBuild,
  STUDIO_PACKAGE,
  type StudioBuildLoader,
  studioConfigFile,
} from '../studio.js'

/** Where `vandra build` writes when `--out` is not given, relative to the project folder. */
export const DEFAULT_STUDIO_OUT = 'dist/studio'

export interface BuildOptions {
  out?: string | undefined
  api?: string | undefined
  loadStudioBuild?: StudioBuildLoader
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

export async function build(project: Project, io: Io, options: BuildOptions = {}): Promise<string> {
  if (options.api !== undefined) {
    const api = options.api.trim()
    const absolute = /^https?:\/\//.test(api)
    if (!api || (!absolute && !api.startsWith('/')))
      throw new UsageError(
        `--api must be an address such as https://cms.example.com or a path such as /cms, not "${options.api}".`,
      )
  }
  const module = await (options.loadStudioBuild ?? loadInstalledStudioBuild)(project.dir)
  if (!module) {
    io.err(`The Studio is not installed in this project. Add it with \`npm install ${STUDIO_PACKAGE}\`.`)
    throw new Failed()
  }
  const studioConfig = await studioConfigFile(project.dir)
  const outDir = path.resolve(project.dir, options.out ?? DEFAULT_STUDIO_OUT)
  io.err(
    studioConfig
      ? `Building the Studio from ${path.basename(studioConfig)}…`
      : 'Copying the prebuilt Studio…',
  )
  const result = await module.buildStudio({
    projectDir: project.dir,
    ...(studioConfig ? { studioConfig } : {}),
    outDir,
  })
  await result.close()
  if (result.first.error) {
    io.err(result.first.error.message)
    throw new Failed()
  }
  if (options.api !== undefined) {
    const index = path.join(outDir, 'index.html')
    const html = await readFile(index, 'utf8')
    const meta = `<meta name="vandra-api" content="${escapeAttribute(options.api.trim())}" />`
    await writeFile(index, html.replace('</head>', `  ${meta}\n  </head>`))
  }
  const shown = path.relative(process.cwd(), outDir) || '.'
  io.err(`Studio written to ${shown} in ${result.first.ms} ms.`)
  if (options.api === undefined)
    io.err('It talks to the server on its own origin. Pass --api <address> to point it at another.')
  // `vandra start` sends these itself. A static host has to be told, and a page cannot set them from a tag.
  io.err(
    "Serve it with these headers, so no other site can show it in a frame: Content-Security-Policy: frame-ancestors 'self', X-Frame-Options: SAMEORIGIN, X-Content-Type-Options: nosniff, Referrer-Policy: same-origin.",
  )
  return outDir
}
