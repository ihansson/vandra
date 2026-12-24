/**
 * `@vandracms/assets-fs` (spec section 06): an asset store that keeps files in a
 * local folder, typically `public/media`, so the site serves them itself.
 *
 * ```ts
 * import { fsAssets } from '@vandracms/assets-fs'
 * export default defineConfig({ assets: fsAssets({ dir: './public/media', baseUrl: '/media' }) })
 * ```
 *
 * Each file is stored flat under its key, which core derives from the content
 * hash and the original extension. A new upload is kept in a private folder,
 * `.vandra/assets` by default, and moved into `dir` when the first document
 * that uses it is published (capability `staging`), so an unpublished upload
 * is never a public file. Nothing else is written to either folder.
 */
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { type AssetMeta, type AssetStore, VandraError } from '@vandracms/core'

export interface FsAssetsOptions {
  /** The folder published files are kept in, which the site serves. A relative path is resolved against the working directory. */
  dir: string
  /** The URL path or address the folder is served at. Default `/media`. */
  baseUrl?: string
  /**
   * The folder unpublished uploads are kept in until a document that uses
   * them is published. It must not be served. Default `.vandra/assets`,
   * resolved against the working directory.
   */
  stagingDir?: string
  /**
   * Accept SVG files. Default false. An SVG can carry script, and this folder
   * is served from the site's own origin, usually with no header that stops
   * it. Turn this on only when everyone who may upload is trusted with that.
   */
  allowSvg?: boolean
  /**
   * More file extensions to accept, beside the images, video, audio, PDFs,
   * fonts and common documents accepted by default. Without the dot, such as
   * `['glb', 'usdz']`. Extensions a site would run or render as a page cannot
   * be added, and `svg` needs `allowSvg`.
   */
  extensions?: readonly string[]
}

export interface FsAssetStore extends AssetStore {
  /** The served folder, as an absolute path. */
  readonly dir: string
  /** The private folder for unpublished uploads, as an absolute path. */
  readonly stagingDir: string
}

/** A key is one file name: letters, digits, `.`, `_` and `-`, never a path. */
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/

/**
 * The kinds of file accepted by default: images, video, audio, PDF, fonts and
 * common documents. A list of what is allowed, because a list of what is
 * refused is always one entry short.
 */
export const DEFAULT_EXTENSIONS: readonly string[] = Object.freeze([
  // Images
  'avif',
  'bmp',
  'gif',
  'heic',
  'heif',
  'ico',
  'jpeg',
  'jpg',
  'png',
  'tif',
  'tiff',
  'webp',
  // Video
  'm4v',
  'mov',
  'mp4',
  'ogv',
  'webm',
  // Audio
  'aac',
  'flac',
  'm4a',
  'mp3',
  'oga',
  'ogg',
  'opus',
  'wav',
  // Documents
  'csv',
  'doc',
  'docx',
  'key',
  'md',
  'numbers',
  'odp',
  'ods',
  'odt',
  'pages',
  'pdf',
  'ppt',
  'pptx',
  'rtf',
  'txt',
  'xls',
  'xlsx',
  'zip',
  // Fonts
  'otf',
  'ttf',
  'woff',
  'woff2',
])

/**
 * Extensions a web server would run or a browser would render as a page from
 * the site's own origin. These can never be added with `extensions`.
 */
const NEVER = new Set([
  'asp',
  'aspx',
  'cgi',
  'cjs',
  'htm',
  'html',
  'js',
  'jsp',
  'mjs',
  'php',
  'phtml',
  'pl',
  'py',
  'sh',
  'shtml',
  'svgz',
  'xht',
  'xhtml',
  'xml',
  'xsl',
])

function checkKey(key: string): void {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key) || key.includes('..'))
    throw new VandraError('validation', `"${key}" is not a valid asset key. A key is a single file name.`, {
      details: { key },
    })
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/** Rename, or copy and remove when the two folders are on different devices. */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EXDEV') throw error
    const temp = `${to}.${randomBytes(6).toString('hex')}.tmp`
    await copyFile(from, temp)
    await rename(temp, to)
    await rm(from, { force: true })
  }
}

function invalidOption(message: string): never {
  throw new VandraError('invalid_schema', message)
}

export function fsAssets(options: FsAssetsOptions): FsAssetStore {
  if (!options || typeof options.dir !== 'string' || options.dir === '')
    throw new VandraError('invalid_schema', 'fsAssets needs a `dir`, such as "./public/media".')
  // The `turbopackIgnore` comments tell Next.js's Turbopack that these paths are
  // only known at run time. Without them it traces the whole project into the
  // server bundle and warns. Keep them through edits; tsc keeps comments.
  const dir = resolve(/*turbopackIgnore: true*/ options.dir)
  const stagingDir = resolve(/*turbopackIgnore: true*/ options.stagingDir ?? join('.vandra', 'assets'))
  if (stagingDir === dir)
    invalidOption(
      'fsAssets needs a `stagingDir` that is not the served `dir`, or unpublished uploads are public.',
    )
  const baseUrl = (options.baseUrl ?? '/media').replace(/\/+$/, '')

  const allowed = new Set(DEFAULT_EXTENSIONS)
  for (const raw of options.extensions ?? []) {
    const ext = String(raw).replace(/^\./, '').toLowerCase()
    if (!/^[a-z0-9]{1,10}$/.test(ext)) invalidOption(`"${raw}" is not a file extension.`)
    if (NEVER.has(ext))
      invalidOption(
        `.${ext} files cannot be accepted, because the site would serve them as pages or scripts.`,
      )
    if (ext === 'svg' && !options.allowSvg)
      invalidOption('To accept SVG files, set `allowSvg: true` rather than listing svg in `extensions`.')
    allowed.add(ext)
  }
  if (options.allowSvg) allowed.add('svg')

  const inDir = (key: string) => {
    checkKey(key)
    return join(/*turbopackIgnore: true*/ dir, key)
  }
  const inStaging = (key: string) => {
    checkKey(key)
    return join(/*turbopackIgnore: true*/ stagingDir, key)
  }

  function checkKind(key: string): void {
    const ext = key.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase()
    // A file with no extension is served as application/octet-stream, which no browser runs.
    if (ext === undefined || allowed.has(ext)) return
    const hint =
      ext === 'svg'
        ? ' SVG files can carry script, so they need `allowSvg: true` on the asset store.'
        : NEVER.has(ext)
          ? ' The site would serve them as pages or scripts.'
          : ' Add the extension to `extensions` on the asset store to accept it.'
    throw new VandraError('validation', `Files ending in .${ext} are not accepted.${hint}`, {
      details: { key, extension: ext },
    })
  }

  return {
    name: 'fs',
    capabilities: { staging: true },
    dir,
    stagingDir,

    async put(key, body, _meta: AssetMeta) {
      const target = inStaging(key)
      checkKind(key)
      // Keys come from the content hash, so a file that is there already holds these bytes.
      if ((await exists(inDir(key))) || (await exists(target))) {
        if (!(body instanceof Uint8Array)) await body.cancel().catch(() => {})
        return
      }
      await mkdir(stagingDir, { recursive: true })
      // Written beside the target and renamed into place, so a reader never
      // sees half a file and an interrupted upload leaves no file under the key.
      const temp = join(stagingDir, `.${key}.${randomBytes(6).toString('hex')}.tmp`)
      try {
        if (body instanceof Uint8Array) await writeFile(temp, body, { flag: 'wx' })
        else
          await pipeline(
            Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>),
            createWriteStream(temp, { flags: 'wx' }),
          )
        await rename(temp, target)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    },

    async publish(key) {
      const target = inDir(key)
      const staged = inStaging(key)
      if (await exists(target)) {
        await rm(staged, { force: true })
        return
      }
      if (!(await exists(staged)))
        throw new VandraError(
          'not_found',
          `The file "${key}" is missing from ${stagingDir}, so it cannot be published. Upload it again.`,
          { details: { key } },
        )
      await mkdir(dir, { recursive: true })
      await move(staged, target)
    },

    async unpublish(key) {
      const target = inDir(key)
      const staged = inStaging(key)
      if (!(await exists(target))) return
      if (await exists(staged)) {
        await rm(target, { force: true })
        return
      }
      await mkdir(stagingDir, { recursive: true })
      await move(target, staged)
    },

    async isPublished(key) {
      return exists(inDir(key))
    },

    async get(key) {
      for (const path of [inDir(key), inStaging(key)]) {
        let handle: Awaited<ReturnType<typeof open>>
        try {
          handle = await open(/*turbopackIgnore: true*/ path, 'r')
        } catch (error) {
          if (isMissing(error)) continue
          throw error
        }
        const stream = Readable.toWeb(handle.createReadStream({ autoClose: true }))
        return stream as unknown as ReadableStream<Uint8Array>
      }
      return null
    },

    async delete(key) {
      await rm(inDir(key), { force: true })
      await rm(inStaging(key), { force: true })
    },

    async url(key) {
      checkKey(key)
      return `${baseUrl}/${encodeURIComponent(key)}`
    },

    async *keys() {
      const seen = new Set<string>()
      // Published files and staged ones, each key once.
      for (const folder of [dir, stagingDir]) {
        let entries: import('node:fs').Dirent[]
        try {
          entries = await readdir(/*turbopackIgnore: true*/ folder, { withFileTypes: true })
        } catch (error) {
          if (isMissing(error)) continue
          throw error
        }
        // Hidden files are uploads in progress, or left by one that failed.
        for (const entry of entries) {
          const name = entry.name
          if (!entry.isFile() || name.startsWith('.') || !KEY_PATTERN.test(name) || seen.has(name)) continue
          seen.add(name)
          yield name
        }
      }
    },
  }
}
