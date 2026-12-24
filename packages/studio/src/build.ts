/**
 * Builds the Studio for a project (spec section 08). With no
 * `vandra.studio.ts` that is a copy of the prebuilt bundle. With one, Vite
 * bundles the Studio with that file as its entry, which is the only way a
 * project's own React components reach the browser.
 *
 * `vandra build` runs it once into a folder; `vandra dev` runs it in watch
 * mode through `createStudioServer`, and serves each new build as it lands.
 *
 * The build always uses this package's own Studio and React, whatever else
 * the project has installed, so a plugin's components and the Studio share
 * one copy of each and their contexts meet.
 *
 * Node only. Nothing in the browser bundle imports this file.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_THEME, defineTheme, isTheme, schemeHead, type Theme } from '@vandracms/ui/theme'

export interface StudioBuildOptions {
  projectDir: string
  /** The project's `vandra.studio.ts`. Without one, the prebuilt Studio is copied. */
  studioConfig?: string
  /** Where the built files go. Emptied first. */
  outDir: string
  /** Build again whenever `vandra.studio.ts` or anything it imports changes. */
  watch?: boolean
  /** Called after each build in watch mode, the first one included, with the error when it failed. */
  onBuild?(result: StudioBuildResult): void
  /** Show Vite's own output. Off by default: only warnings and errors are printed. */
  verbose?: boolean
}

export interface StudioBuildResult {
  /** Why the build failed. The files of the last good build stay in place. */
  error?: Error
  /** How long it took, in milliseconds. */
  ms: number
}

export interface StudioBuild {
  /** The first build's result. */
  readonly first: StudioBuildResult
  /** Stop watching. Does nothing after a one-off build. */
  close(): Promise<void>
}

const here = path.dirname(fileURLToPath(import.meta.url))
/** Running from `src` inside the repository, rather than from the published `dist`. */
const fromSource = path.basename(here) === 'src'
const extension = fromSource ? '.ts' : '.js'
const own = {
  index: path.join(here, `index${extension}`),
  boot: path.join(here, fromSource ? 'boot.tsx' : 'boot.js'),
  notices: path.join(here, '..', 'THIRD-PARTY-NOTICES.md'),
  prebuilt: [path.join(here, 'app'), path.join(here, '..', 'dist', 'app')],
}

/** The page every Studio bundle starts from. The head script is filled in at build time. */
export const STUDIO_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Vandra Studio</title>
    <!-- vandra:scheme-head -->
    <style>
      body {
        margin: 0;
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
`

const STAND_IN = '\0vandra-studio-stand-in'
/** What `vandra.studio.ts` gets for `@vandracms/studio` when it is run in Node to read its theme. */
const STAND_IN_SOURCE = [
  'export const defineStudio = (config = {}) => config',
  'export const defineStudioPlugin = (def) => def',
  'export const defineTheme = (theme) => theme',
  'export const useDocumentViews = () => []',
  'export const useStudioTools = () => []',
  'export const useDocumentActions = () => []',
  'export const useDocumentBadges = () => []',
].join('\n')

const REACT_STAND_IN = '\0vandra-react-stand-in'
/** Enough of React for a module that defines components at load time without rendering any. */
const REACT_STAND_IN_SOURCE = [
  'const component = (render) => render',
  'const nothing = () => null',
  'export const jsx = nothing, jsxs = nothing, jsxDEV = nothing, createElement = nothing',
  'export const Fragment = Symbol.for("react.fragment")',
  'export const forwardRef = component, memo = component, lazy = component',
  'export const createContext = (value) => ({ Provider: nothing, Consumer: nothing, _currentValue: value })',
  'export class Component {}',
  'export class PureComponent {}',
  'export default { createElement, Fragment, forwardRef, memo, lazy, createContext, Component, PureComponent }',
].join('\n')

/** Where the generated entry of a project's Studio build lives. Inside `node_modules`, so it is never committed. */
export function entryDir(projectDir: string): string {
  return path.join(projectDir, 'node_modules', '.vandra', 'studio-entry')
}

export async function buildStudio(options: StudioBuildOptions): Promise<StudioBuild> {
  const outDir = path.resolve(options.projectDir, options.outDir)
  if (!options.studioConfig) {
    const started = Date.now()
    const prebuilt = await firstExisting(own.prebuilt)
    if (!prebuilt)
      throw new Error('The prebuilt Studio is missing. Run: pnpm --filter @vandracms/studio build')
    await rm(outDir, { recursive: true, force: true })
    await cp(prebuilt, outDir, { recursive: true })
    const first = { ms: Date.now() - started }
    options.onBuild?.(first)
    return { first, close: async () => {} }
  }

  const configFile = path.resolve(options.projectDir, options.studioConfig)
  const root = entryDir(options.projectDir)
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'index.html'), STUDIO_HTML)
  await writeFile(
    path.join(root, 'main.tsx'),
    [
      '// Written by @vandracms/studio for the Studio build. Changes here are overwritten.',
      `import config from ${JSON.stringify(toImport(configFile))}`,
      `import { bootStudio } from '@vandracms/studio/boot'`,
      '',
      'bootStudio(config)',
      '',
    ].join('\n'),
  )

  const vite = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const require = createRequire(import.meta.url)
  const packageDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`))
  const resolve = {
    alias: [
      { find: /^@vandracms\/studio$/, replacement: own.index },
      { find: /^@vandracms\/studio\/boot$/, replacement: own.boot },
      { find: /^react$/, replacement: packageDir('react') },
      { find: /^react\/(.*)$/, replacement: `${packageDir('react')}/$1` },
      { find: /^react-dom$/, replacement: packageDir('react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: `${packageDir('react-dom')}/$1` },
    ],
    // Inside the Vandra repository the packages are read from source.
    ...(fromSource ? { conditions: ['@vandracms/source', ...vite.defaultClientConditions] } : {}),
  }

  /**
   * The theme, read by running `vandra.studio.ts` in Node, so the page head
   * can set the theme's background before the Studio's code has loaded.
   * `@vandracms/studio` is swapped for a stand-in there, since only the plain
   * config is wanted and the Studio itself needs a browser. When the file
   * cannot run in Node (a plugin that touches \`window\` as it loads), the
   * head keeps the default backgrounds and the Studio applies the theme as
   * it starts.
   */
  async function loadTheme(): Promise<Theme> {
    try {
      const { module } = await vite.runnerImport<{ default?: { theme?: unknown } }>(configFile, {
        configFile: false,
        root: options.projectDir,
        logLevel: 'silent',
        plugins: [
          {
            name: 'vandra-studio-stand-in',
            enforce: 'pre',
            resolveId(id: string) {
              if (id === '@vandracms/studio') return STAND_IN
              // Nothing renders here, so React is a stand-in too.
              if (/^react(-dom)?(\/|$)/.test(id)) return REACT_STAND_IN
              return undefined
            },
            load(id: string) {
              if (id === STAND_IN) return STAND_IN_SOURCE
              if (id === REACT_STAND_IN) return REACT_STAND_IN_SOURCE
              return undefined
            },
          },
          react(),
        ],
      })
      const theme = module.default?.theme
      if (theme === undefined) return DEFAULT_THEME
      return isTheme(theme) ? theme : defineTheme(theme as Parameters<typeof defineTheme>[0])
    } catch (error) {
      if (options.verbose)
        console.warn(`Could not read the theme of ${path.basename(configFile)} in Node:`, error)
      return DEFAULT_THEME
    }
  }

  const config = {
    configFile: false as const,
    root,
    base: './',
    logLevel: options.verbose ? ('info' as const) : ('warn' as const),
    clearScreen: false,
    mode: options.watch ? 'development' : 'production',
    plugins: [
      react(),
      {
        name: 'vandra-studio-head',
        // Sets the stored scheme and density, and the theme's page background, before the first paint.
        async transformIndexHtml(html: string) {
          const theme = await loadTheme()
          let page = html.replace('<!-- vandra:scheme-head -->', schemeHead(theme))
          if (theme.brand?.name)
            page = page.replace(
              '<title>Vandra Studio</title>',
              `<title>${escapeHtml(theme.brand.name)} Studio</title>`,
            )
          return page
        },
      },
      {
        name: 'vandra-third-party-notices',
        async generateBundle(this: {
          emitFile(file: { type: 'asset'; fileName: string; source: string }): void
        }) {
          const source = await readFile(own.notices, 'utf8').catch(() => undefined)
          if (source) this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.md', source })
        },
      },
    ],
    resolve,
    build: {
      outDir,
      emptyOutDir: true,
      chunkSizeWarningLimit: 1500,
      ...(options.watch ? { watch: {}, minify: false, sourcemap: true } : {}),
    },
  }

  if (!options.watch) {
    const started = Date.now()
    try {
      await vite.build(config)
    } catch (error) {
      throw explain(error, configFile)
    }
    const first = { ms: Date.now() - started }
    options.onBuild?.(first)
    return { first, close: async () => {} }
  }

  let started = Date.now()
  let failed: Error | undefined
  let resolveFirst!: (result: StudioBuildResult) => void
  const firstBuild = new Promise<StudioBuildResult>((done) => {
    resolveFirst = done
  })
  let firstDone = false
  const report = (result: StudioBuildResult) => {
    options.onBuild?.(result)
    if (!firstDone) {
      firstDone = true
      resolveFirst(result)
    }
  }
  const watcher = (await vite.build(config)) as unknown as {
    on(event: 'event', listener: (event: WatchEvent) => void): void
    close(): Promise<void>
  }
  watcher.on('event', (event) => {
    if (event.code === 'START') {
      started = Date.now()
      failed = undefined
    } else if (event.code === 'BUNDLE_END') void event.result?.close?.()
    else if (event.code === 'ERROR') {
      failed = explain(event.error, configFile)
      void event.result?.close?.()
      report({ error: failed, ms: Date.now() - started })
    } else if (event.code === 'END' && !failed) report({ ms: Date.now() - started })
  })
  const first = await firstBuild
  return { first, close: () => watcher.close() }
}

interface WatchEvent {
  code: 'START' | 'BUNDLE_START' | 'BUNDLE_END' | 'END' | 'ERROR'
  error?: unknown
  result?: { close?(): Promise<void> | void }
}

function explain(error: unknown, configFile: string): Error {
  const message = error instanceof Error ? error.message : String(error)
  const wrapped = new Error(`The Studio build from ${path.basename(configFile)} failed. ${message}`)
  wrapped.cause = error
  return wrapped
}

/** An import specifier for an absolute file, which Vite reads as a path on disk. */
function toImport(file: string): string {
  return file.split(path.sep).join('/')
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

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
