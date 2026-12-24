/**
 * Serves the Studio as static files. This is the hook `vandra dev` looks for
 * (`@vandracms/studio/serve`, see "The Studio hook" in the `vandra` package's
 * README): requests under `basePath` are answered here, and every other
 * request is passed on to the API by returning `null`.
 *
 * With no `vandra.studio.ts` the prebuilt bundle is served as it ships.
 * With one, the Studio is built for the project first (`./build.ts`), and in
 * watch mode built again on every change: the page reloads itself when a
 * new build lands, and a failed build shows its error in the page and keeps
 * the last good build's files.
 *
 * Node only. Nothing in the browser bundle imports this file.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildStudio, entryDir, type StudioBuild, type StudioBuildResult } from './build.js'

export interface StudioServeOptions {
  /** Where the Studio is mounted, such as `/studio`. */
  basePath: string
  /** Where the API is mounted on the same origin, such as `/`. Its routes are under `/v1/`. */
  apiBasePath: string
  projectDir: string
  /** The project's `vandra.studio.ts`, when it has one. The Studio is then built for the project with Vite. */
  studioConfig?: string
  /**
   * With `studioConfig`, build again on every change and reload open pages.
   * `vandra dev` sets it; a hosted server builds once at start.
   */
  watch?: boolean
  /** The folder holding the built Studio. Defaults to the one this package ships, or the project's own build. */
  appDir?: string
  /** Where build progress is printed. Defaults to the console's error stream. */
  log?(line: string): void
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

/** The address under the Studio's base where a watching build tells pages to reload. */
const EVENTS = '__vandra/events'

export async function createStudioServer(options: StudioServeOptions): Promise<StudioMount> {
  const base = `/${options.basePath.replace(/^\/+|\/+$/g, '')}`
  const log = options.log ?? ((line: string) => console.error(line))
  let build: StudioBuild | undefined
  let lastError: Error | undefined
  /** Pages open in watch mode, told to reload after each build. */
  const listeners = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  const tell = (event: string, data: Record<string, unknown> = {}) => {
    for (const listener of listeners) {
      try {
        listener.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      } catch {
        listeners.delete(listener)
      }
    }
  }

  let appDir: string | undefined
  if (options.studioConfig && !options.appDir) {
    const name = path.basename(options.studioConfig)
    const outDir = path.join(path.dirname(entryDir(options.projectDir)), 'studio')
    let builds = 0
    const onBuild = (result: StudioBuildResult) => {
      builds += 1
      lastError = result.error
      if (!result.error) appDir = outDir
      if (result.error) log(`Studio build failed: ${result.error.message}`)
      else log(`Studio built from ${name} in ${result.ms} ms${builds > 1 ? ', reloading open pages' : ''}`)
      if (result.error) tell('failed', { message: result.error.message })
      else tell('reload')
    }
    log(`Building the Studio from ${name}…`)
    try {
      build = await buildStudio({
        projectDir: options.projectDir,
        studioConfig: options.studioConfig,
        outDir,
        watch: options.watch ?? false,
        onBuild,
      })
    } catch (error) {
      // A one-off build that fails: the server still starts, and the page says why.
      lastError = error instanceof Error ? error : new Error(String(error))
      log(`Studio build failed: ${lastError.message}`)
    }
    appDir = await firstExisting([outDir])
  } else appDir = await firstExisting(options.appDir ? [options.appDir] : SHIPPED)

  const text = (status: number, body: string, headers: Record<string, string> = {}) =>
    new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers } })

  // The Studio is never shown inside another site's page, so a click meant for
  // something else cannot land on it.
  const PAGE_HEADERS = {
    'Content-Type': TYPES['.html'] as string,
    'Content-Security-Policy': "frame-ancestors 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    // An address in the Studio never travels to another site, whatever it holds.
    'Referrer-Policy': 'same-origin',
  }

  async function index(dir: string | undefined): Promise<Response> {
    const watching = options.watch === true && build !== undefined
    // No build to fall back on, or a one-off build that failed: the page is the error.
    if (lastError && (!dir || !watching)) {
      const fix = watching
        ? `Fix ${path.basename(options.studioConfig ?? 'vandra.studio.ts')} and this page reloads with the new build.`
        : 'Fix it and start the server again.'
      const page = `<!doctype html><meta charset="utf-8"><title>Studio build failed</title><body style="font:14px/1.5 system-ui,sans-serif;margin:2rem"><h1>The Studio could not be built</h1><pre style="white-space:pre-wrap">${escapeAttribute(lastError.message)}</pre><p>${fix}</p>${watching ? `<script>${reloadScript(undefined)}</script>` : ''}`
      return new Response(page, {
        status: 500,
        headers: { ...PAGE_HEADERS, 'Cache-Control': 'no-store' },
      })
    }
    if (!dir) return text(503, 'The Studio has not been built. Run: pnpm --filter @vandracms/studio build')
    const html = await readFile(path.join(dir, 'index.html'), 'utf8')
    // Tells the page where the API is. The page itself is the same for every project.
    let head = `<meta name="vandra-api" content="${escapeAttribute(options.apiBasePath)}" />`
    if (watching) head += `\n    <script>${reloadScript(lastError)}</script>`
    return new Response(html.replace('</head>', `  ${head}\n  </head>`), {
      headers: { ...PAGE_HEADERS, 'Cache-Control': 'no-cache' },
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
      let relative: string
      try {
        relative = decodeURIComponent(pathname.slice(base.length + 1))
      } catch {
        return text(400, 'Bad path.')
      }
      if (relative === EVENTS && options.watch && build) return events()
      if (relative === '' || relative === 'index.html') return index(appDir)
      if (!appDir)
        return text(503, 'The Studio has not been built. Run: pnpm --filter @vandracms/studio build')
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
    async close() {
      for (const listener of listeners) {
        try {
          listener.close()
        } catch {}
      }
      listeners.clear()
      await build?.close()
    },
  }

  function events(): Response {
    let own: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        own = controller
        listeners.add(controller)
        controller.enqueue(encoder.encode(': connected\n\n'))
      },
      cancel() {
        if (own) listeners.delete(own)
      },
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' },
    })
  }
}

/**
 * Reloads the page after each new build. A failed build is shown in a bar
 * at the top of the page, and the page keeps running the last good build.
 */
function reloadScript(error: Error | undefined): string {
  return `(function(){function bar(t){var b=document.getElementById('vandra-build-error');if(!b){b=document.createElement('pre');b.id='vandra-build-error';b.setAttribute('role','alert');b.style.cssText='position:fixed;inset:0 0 auto 0;z-index:99999;margin:0;padding:8px 12px;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;background:#7f1d1d;color:#fff;max-height:40vh;overflow:auto';document.documentElement.appendChild(b)}b.textContent='Studio build failed. '+t}var m=${JSON.stringify(error?.message ?? '').replace(/</g, '\\u003c')};if(m)bar(m);var s=new EventSource('./${EVENTS}');s.addEventListener('reload',function(){location.reload()});s.addEventListener('failed',function(e){bar(JSON.parse(e.data).message)})})();`
}
