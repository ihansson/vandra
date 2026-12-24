/**
 * `vandra export <dir>` (spec sections 06 and 10): every document, both
 * copies, and every asset file, written to a portable archive.
 */
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { type AnyConfig, ASSET_TYPE, assetKey, type Perspective, type StoredDocument } from '@vandracms/core'
import {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  type ArchiveManifest,
  MANIFEST_FILE,
  SAFE_SEGMENT,
  stableJson,
} from '../archive.js'
import { type Io, plural, UsageError } from '../io.js'

export interface ExportOptions {
  /** Replace an earlier export in the target folder. Any other folder that is not empty is refused. */
  force?: boolean
  /**
   * Keep comment threads (`@vandracms/comments`). They are notes about content,
   * not content (spec section 09), so an archive leaves them out unless asked.
   */
  comments?: boolean
  /**
   * Keep webhook deliveries (`@vandracms/webhooks`). They are an outbox, not
   * content: imported into another server with the same plugin, pending ones
   * would be sent again from there, so an archive leaves them out unless asked.
   */
  deliveries?: boolean
  now?: () => Date
}

/** The type that holds comment threads. Written out, so the command line does not depend on the plugin. */
export const COMMENT_THREAD_TYPE = 'comments.thread'

/** The type that holds webhook deliveries, written out for the same reason. */
export const WEBHOOK_DELIVERY_TYPE = 'webhooks.delivery'

/** `_rev` belongs to the store that assigned it; the new store assigns its own. */
function portable(doc: StoredDocument): Record<string, unknown> {
  const { _rev, ...rest } = doc
  return rest
}

function checkSegment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`The ${what} "${value}" cannot be used as a file name.`)
  return value
}

async function isEmptyDir(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length === 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

/** Whether the folder holds an archive's manifest, so replacing it can only lose an older archive. */
async function isArchive(dir: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await readFile(path.join(dir, MANIFEST_FILE), 'utf8')) as { format?: unknown }
    return manifest?.format === ARCHIVE_FORMAT
  } catch {
    return false
  }
}

/** `inner` is `outer` or inside it. */
function within(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export async function runExport(
  config: AnyConfig,
  dir: string,
  options: ExportOptions = {},
): Promise<ArchiveManifest> {
  const target = path.resolve(dir)
  // The working directory is the project folder (loadProject moves there).
  if (within(process.cwd(), target))
    throw new UsageError(`${target} holds the project. Export to a folder of its own.`)
  if (!(await isEmptyDir(target))) {
    // --force replaces an older archive and nothing else: pointed at the
    // content folder or the project by mistake, it must not delete them.
    if (!(await isArchive(target)))
      throw new UsageError(
        `${target} is not empty and is not a Vandra export (it has no ${MANIFEST_FILE}). Choose a new or empty folder.`,
      )
    if (!options.force)
      throw new UsageError(
        `${target} holds an earlier export. Pass --force to replace it, or choose a new folder.`,
      )
  }

  // Written next to the target and moved into place at the end, so a failed
  // export never leaves half an archive where a good one was.
  const work = `${target}.partial-${process.pid}`
  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })

  try {
    const { store, assets } = config
    const manifest: ArchiveManifest = {
      format: ARCHIVE_FORMAT,
      version: ARCHIVE_VERSION,
      exportedAt: (options.now?.() ?? new Date()).toISOString(),
      store: store.name,
      documents: { published: 0, drafts: 0 },
      assets: [],
      missingAssets: [],
      publishedRevs: {},
    }
    const keys = new Set<string>()
    const perspectives: Perspective[] = store.capabilities.drafts ? ['published', 'draft'] : ['published']
    for (const perspective of perspectives) {
      const folder = perspective === 'published' ? 'content' : 'drafts'
      for await (const doc of store.list(null, { perspective })) {
        if (doc._type === COMMENT_THREAD_TYPE && !options.comments) continue
        if (doc._type === WEBHOOK_DELIVERY_TYPE && !options.deliveries) continue
        const type = checkSegment(doc._type, 'type')
        const id = checkSegment(doc._id, 'id')
        await mkdir(path.join(work, folder, type), { recursive: true })
        await writeFile(path.join(work, folder, type, `${id}.json`), stableJson(portable(doc)))
        if (perspective === 'published') {
          manifest.documents.published++
          manifest.publishedRevs[id] = doc._rev
        } else manifest.documents.drafts++
        if (doc._type === ASSET_TYPE && typeof doc.hash === 'string')
          keys.add(assetKey(doc.hash, typeof doc.filename === 'string' ? doc.filename : undefined))
      }
    }

    if (keys.size && assets) {
      await mkdir(path.join(work, 'assets'), { recursive: true })
      for (const key of [...keys].sort()) {
        checkSegment(key, 'asset key')
        const body = await assets.get(key)
        if (!body) {
          manifest.missingAssets.push(key)
          continue
        }
        const file = path.join(work, 'assets', key)
        let size = 0
        const counted = Readable.fromWeb(body as import('node:stream/web').ReadableStream).on(
          'data',
          (chunk) => {
            size += (chunk as Buffer).byteLength
          },
        )
        await pipeline(counted, createWriteStream(file))
        manifest.assets.push({ key, size })
      }
    } else manifest.missingAssets.push(...[...keys].sort())

    await writeFile(path.join(work, MANIFEST_FILE), stableJson(manifest))
    await rm(target, { recursive: true, force: true })
    await rename(work, target)
    return manifest
  } catch (error) {
    await rm(work, { recursive: true, force: true })
    throw error
  }
}

export async function exportCommand(
  config: AnyConfig,
  io: Io,
  dir: string | undefined,
  options: ExportOptions,
): Promise<void> {
  if (!dir) throw new UsageError('Name the folder to export to, as `vandra export <dir>`.')
  const manifest = await runExport(config, dir, options)
  const { published, drafts } = manifest.documents
  io.out(
    `Exported ${plural(published, 'published document')}, ${plural(drafts, 'draft')} and ${plural(manifest.assets.length, 'asset file')} to ${path.resolve(dir)}.`,
  )
  if (manifest.missingAssets.length)
    io.err(
      `Warning: ${plural(manifest.missingAssets.length, 'asset file')} could not be found in the asset store and ${manifest.missingAssets.length === 1 ? 'is' : 'are'} not in the archive: ${manifest.missingAssets.join(', ')}`,
    )
}
