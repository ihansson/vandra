/**
 * Serves the prebuilt Studio as static files. This is the hook `vandra dev`
 * looks for (`@vandra/studio/serve`, see "The Studio hook" in the `vandra`
 * package's README): requests under `basePath` are answered here, and every
 * other request is passed on to the API by returning `null`.
 *
 * Node only. Nothing in the browser bundle imports this file.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface StudioServeOptions {
  /** Where the Studio is mounted, such as `/studio`. */
  basePath: string
  /** Where the API is mounted on the same origin, such as `/`. Its routes are under `/v1/`. */
  apiBasePath: string
  projectDir: string
  /** The project's `vandra.studio.ts`, when it has one. Not used yet: Studio plugins need a Vite build (M4). */
  studioConfig?: string
  /** The folder holding the built Studio. Defaults to the one this package ships. */
  appDir?: string
}

export interface StudioMount {
  handle(request: Request): Promise<Response | null>
  close?(): Promise<void>
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

const here = path.dirname(fileURLToPath(import.meta.url))
/** `dist/app` beside the compiled file, or from the source file when running from source. */
const SHIPPED = [path.join(here, 'app'), path.join(here, '..', 'dist', 'app')]

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

async function firstExisting(dirs: string[]): Promise<string | undefined> {
  for (const dir of dirs) {
    try {
      await readFile(path.join(dir, 'index.html'))
      return dir
    } catch {
      // Try the next place.
    }
  }
  return undefined
}

export async function createStudioServer(options: StudioServeOptions): Promise<StudioMount> {
  const base = `/${options.basePath.replace(/^\/+|\/+$/g, '')}`
  const appDir = await firstExisting(options.appDir ? [options.appDir] : SHIPPED)
  if (options.studioConfig)
    console.warn(
      `Studio plugins are not loaded yet, so ${path.basename(options.studioConfig)} is ignored and the built-in Studio is served.`,
    )

  const text = (status: number, body: string, headers: Record<string, string> = {}) =>
    new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers } })

  async function index(dir: string): Promise<Response> {
    const html = await readFile(path.join(dir, 'index.html'), 'utf8')
    // Tells the page where the API is. The page itself is the same for every project.
    const meta = `<meta name="vandra-api" content="${escapeAttribute(options.apiBasePath)}" />`
    return new Response(html.replace('</head>', `  ${meta}\n  </head>`), {
      headers: { 'Content-Type': TYPES['.html'] as string, 'Cache-Control': 'no-cache' },
    })
  }

  return {
    async handle(request) {
      const url = new URL(request.url)
      const pathname = url.pathname
      if (pathname !== base && !pathname.startsWith(`${base}/`)) return null
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return text(405, 'The Studio is static files. Use GET.', { Allow: 'GET, HEAD' })
      // Relative links in the page need the trailing slash.
      if (pathname === base)
        return new Response(null, { status: 308, headers: { Location: `${base}/${url.search}` } })
      if (!appDir) return text(503, 'The Studio has not been built. Run: pnpm --filter @vandra/studio build')

      let relative: string
      try {
        relative = decodeURIComponent(pathname.slice(base.length + 1))
      } catch {
        return text(400, 'Bad path.')
      }
      if (relative === '' || relative === 'index.html') return index(appDir)
      const file = path.resolve(appDir, relative)
      // Nothing outside the Studio's own folder is ever read.
      if (!file.startsWith(appDir + path.sep) || relative.includes('\0')) return text(404, 'Not found.')
      try {
        const body = await readFile(file)
        return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), {
          headers: {
            'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
            // Built files carry a hash of their content in their names.
            'Cache-Control': relative.startsWith('assets/')
              ? 'public, max-age=31536000, immutable'
              : 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch {
        return text(404, 'Not found.')
      }
    },
  }
}
