/**
 * Where resized images are kept. The key names the source file's content
 * hash and the transform, so an entry never goes stale: a changed file is a
 * new hash.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CachedImage {
  body: Uint8Array
  contentType: string
}

export interface ImageCache {
  get(key: string): Promise<CachedImage | undefined>
  set(key: string, image: CachedImage): Promise<void>
}

/** Kept in memory, the least recently used dropped past `maxBytes` (default 64 MB). Lost on restart. */
export function memoryCache(options: { maxBytes?: number } = {}): ImageCache {
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024
  const entries = new Map<string, CachedImage>()
  let bytes = 0
  return {
    async get(key) {
      const hit = entries.get(key)
      if (hit) {
        entries.delete(key)
        entries.set(key, hit)
      }
      return hit
    },
    async set(key, image) {
      if (image.body.byteLength > maxBytes) return
      const old = entries.get(key)
      if (old) {
        bytes -= old.body.byteLength
        entries.delete(key)
      }
      entries.set(key, image)
      bytes += image.body.byteLength
      for (const [oldest, entry] of entries) {
        if (bytes <= maxBytes) break
        entries.delete(oldest)
        bytes -= entry.body.byteLength
      }
    },
  }
}

const EXTENSIONS: Record<string, string> = {
  'image/avif': 'avif',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
}
const TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type]))

/**
 * Kept as files in `dir`, which survive a restart. Nothing is removed: the
 * folder grows with every size asked for, so put it where it may be emptied.
 */
export function diskCache(options: { dir: string }): ImageCache {
  const dir = options.dir
  // The comment tells Next.js's Turbopack the folder is only known at run time.
  const path = (key: string, ext: string) => join(/*turbopackIgnore: true*/ dir, `${key}.${ext}`)
  return {
    async get(key) {
      for (const ext of Object.keys(TYPES)) {
        try {
          return { body: new Uint8Array(await readFile(path(key, ext))), contentType: TYPES[ext]! }
        } catch {}
      }
      return undefined
    },
    async set(key, image) {
      const ext = EXTENSIONS[image.contentType]
      if (!ext) return
      // Written aside and moved in place, so a reader never sees half a file.
      const temp = `${path(key, ext)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      try {
        await writeFile(temp, image.body)
      } catch (error) {
        // The folder is made on first use, and again if someone deleted it while the server runs.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        await mkdir(dir, { recursive: true })
        await writeFile(temp, image.body)
      }
      try {
        await rename(temp, path(key, ext))
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
    },
  }
}
