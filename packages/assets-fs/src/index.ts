/**
 * `@vandra/assets-fs` (spec section 06): an asset store that keeps files in a
 * local folder, typically `public/media`, so the site serves them itself.
 *
 * ```ts
 * import { fsAssets } from '@vandra/assets-fs'
 * export default defineConfig({ assets: fsAssets({ dir: './public/media', baseUrl: '/media' }) })
 * ```
 *
 * Each file is stored flat under its key, which core derives from the content
 * hash and the original extension. Nothing else is written to the folder.
 */
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { type AssetMeta, type AssetStore, VandraError } from '@vandra/core'

export interface FsAssetsOptions {
  /** The folder files are kept in. A relative path is resolved against the working directory. */
  dir: string
  /** The URL path or address the folder is served at. Default `/media`. */
  baseUrl?: string
}

export interface FsAssetStore extends AssetStore {
  /** The folder, as an absolute path. */
  readonly dir: string
}

/** A key is one file name: letters, digits, `.`, `_` and `-`, never a path. */
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/

/**
 * Extensions a web server would run or a browser would render as a page from
 * the site's own origin. Files served from the site itself must never be
 * either, so these are refused.
 */
const REFUSED_EXTENSIONS = new Set([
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
  'xht',
  'xhtml',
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

export function fsAssets(options: FsAssetsOptions): FsAssetStore {
  if (!options || typeof options.dir !== 'string' || options.dir === '')
    throw new VandraError('invalid_schema', 'fsAssets needs a `dir`, such as "./public/media".')
  const dir = resolve(options.dir)
  const baseUrl = (options.baseUrl ?? '/media').replace(/\/+$/, '')
  const pathOf = (key: string) => {
    checkKey(key)
    return join(dir, key)
  }

  return {
    name: 'fs',
    capabilities: {},
    dir,

    async put(key, body, _meta: AssetMeta) {
      const target = pathOf(key)
      const ext = key.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase()
      if (ext && REFUSED_EXTENSIONS.has(ext))
        throw new VandraError(
          'validation',
          `Files ending in .${ext} are not accepted, because the site would serve them as pages or scripts.`,
          { details: { key } },
        )
      // Keys come from the content hash, so a file that is there already holds these bytes.
      if (await exists(target)) {
        if (!(body instanceof Uint8Array)) await body.cancel().catch(() => {})
        return
      }
      await mkdir(dir, { recursive: true })
      // Written beside the target and renamed into place, so a reader never
      // sees half a file and an interrupted upload leaves no file under the key.
      const temp = join(dir, `.${key}.${randomBytes(6).toString('hex')}.tmp`)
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

    async get(key) {
      let handle: Awaited<ReturnType<typeof open>>
      try {
        handle = await open(pathOf(key), 'r')
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      }
      const stream = Readable.toWeb(handle.createReadStream({ autoClose: true }))
      return stream as unknown as ReadableStream<Uint8Array>
    },

    async delete(key) {
      await rm(pathOf(key), { force: true })
    },

    async url(key) {
      checkKey(key)
      return `${baseUrl}/${encodeURIComponent(key)}`
    },
  }
}
