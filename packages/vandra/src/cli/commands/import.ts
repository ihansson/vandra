/**
 * `vandra import <dir>` (spec sections 06 and 10): load a portable archive
 * into the configured store and asset store.
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  type AnyConfig,
  ASSET_TYPE,
  assetKey,
  isValidId,
  type Mutation,
  type Perspective,
  type StoredDocument,
} from '@vandracms/core'
import {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  type ArchiveManifest,
  MANIFEST_FILE,
  SAFE_SEGMENT,
} from '../archive.js'
import { type Io, plural, UsageError } from '../io.js'

export interface ImportOptions {
  /** Replace copies that already exist in the store. Without it an import into a store holding any of the ids is refused. */
  overwrite?: boolean
}

export interface ImportResult {
  published: number
  drafts: number
  assets: number
  /** Drafts left out because the store keeps no drafts. */
  skippedDrafts: number
}

const BATCH = 200

async function readManifest(dir: string): Promise<ArchiveManifest> {
  let text: string
  try {
    text = await readFile(path.join(dir, MANIFEST_FILE), 'utf8')
  } catch {
    throw new UsageError(`${dir} is not a Vandra export: it has no ${MANIFEST_FILE}.`)
  }
  const manifest = JSON.parse(text) as Partial<ArchiveManifest>
  if (manifest.format !== ARCHIVE_FORMAT)
    throw new UsageError(`${MANIFEST_FILE} in ${dir} is not a Vandra export manifest.`)
  if (manifest.version !== ARCHIVE_VERSION)
    throw new UsageError(
      `This export is format version ${manifest.version}, and this version of vandra reads version ${ARCHIVE_VERSION}. Update vandra.`,
    )
  return { publishedRevs: {}, assets: [], missingAssets: [], ...manifest } as ArchiveManifest
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => !name.startsWith('.')).sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Every document in one folder of the archive, checked against its path. */
async function readCopies(root: string): Promise<StoredDocument[]> {
  const docs: StoredDocument[] = []
  const seen = new Map<string, string>()
  for (const type of await listDir(root)) {
    if (!SAFE_SEGMENT.test(type))
      throw new UsageError(`The archive folder ${path.join(root, type)} is not a type name.`)
    for (const name of await listDir(path.join(root, type))) {
      const file = path.join(root, type, name)
      if (!name.endsWith('.json')) throw new UsageError(`The archive file ${file} is not a .json document.`)
      const id = name.slice(0, -'.json'.length)
      if (!isValidId(id)) throw new UsageError(`The archive file ${file} is not named by a valid id.`)
      let doc: Record<string, unknown>
      try {
        doc = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
      } catch (error) {
        throw new UsageError(`The archive file ${file} is not valid JSON: ${(error as Error).message}`)
      }
      if ((doc._id !== undefined && doc._id !== id) || (doc._type !== undefined && doc._type !== type))
        throw new UsageError(
          `The archive file ${file} holds ${String(doc._type)}/${String(doc._id)}, which does not match its path.`,
        )
      const other = seen.get(id)
      if (other) throw new UsageError(`The archive has the id "${id}" twice, under ${other}/ and ${type}/.`)
      seen.set(id, type)
      const { _rev, ...rest } = doc
      docs.push({ ...rest, _id: id, _type: type, _rev: '' } as StoredDocument)
    }
  }
  return docs
}

async function existing(config: AnyConfig, ids: string[], perspective: Perspective): Promise<Set<string>> {
  const found = new Set<string>()
  for (let i = 0; i < ids.length; i += BATCH) {
    const slice = ids.slice(i, i + BATCH)
    const docs = await config.store.get(slice, { perspective })
    docs.forEach((doc, j) => {
      if (doc) found.add(slice[j]!)
    })
  }
  return found
}

async function write(config: AnyConfig, mutations: Mutation[], revs: Map<string, string>): Promise<void> {
  for (let i = 0; i < mutations.length; i += BATCH) {
    const result = await config.store.write(mutations.slice(i, i + BATCH), { operation: 'vandra.import' })
    if (!result.ok) {
      const failed = result.results.find((entry) => !entry.ok)
      const imported = i + result.results.filter((entry) => entry.ok).length
      throw new Error(
        `The store refused "${failed?.id}": ${failed && !failed.ok ? failed.message : 'unknown error'}. ` +
          `About ${plural(imported, 'copy', 'copies')} had been written before it; run the import again with --overwrite once the cause is fixed.`,
      )
    }
    for (const entry of result.results)
      if (entry.ok && entry.rev) revs.set(`${entry.perspective}:${entry.id}`, entry.rev)
  }
}

export async function runImport(
  config: AnyConfig,
  dir: string,
  options: ImportOptions = {},
): Promise<ImportResult & { warnings: string[] }> {
  const source = path.resolve(dir)
  const manifest = await readManifest(source)
  const published = await readCopies(path.join(source, 'content'))
  let drafts = await readCopies(path.join(source, 'drafts'))
  const warnings: string[] = []

  const publishedTypes = new Map(published.map((doc) => [doc._id, doc._type]))
  for (const draft of drafts) {
    const type = publishedTypes.get(draft._id)
    if (type && type !== draft._type)
      throw new UsageError(`The archive has "${draft._id}" as a ${type} and as a ${draft._type} draft.`)
  }

  let skippedDrafts = 0
  if (drafts.length && !config.store.capabilities.drafts) {
    skippedDrafts = drafts.length
    warnings.push(
      `${plural(drafts.length, 'draft')} left out, because this store keeps no drafts. Publish them in the old store and export again to bring them over.`,
    )
    drafts = []
  }

  // Refuse before writing anything, so a mistaken target is left untouched.
  if (!options.overwrite) {
    const taken = [
      ...(await existing(
        config,
        published.map((doc) => doc._id),
        'published',
      )),
      ...(config.store.capabilities.drafts
        ? await existing(
            config,
            drafts.map((doc) => doc._id),
            'draft',
          )
        : []),
    ]
    const unique = [...new Set(taken)]
    if (unique.length)
      throw new UsageError(
        `The store already holds ${plural(unique.length, 'document')} with ids in this archive (${unique.slice(0, 5).join(', ')}${unique.length > 5 ? ', ...' : ''}). Pass --overwrite to replace them.`,
      )
  }

  // Asset files first, so no asset document is ever without its file.
  const assetDocs = new Map<string, StoredDocument>()
  for (const doc of [...published, ...drafts])
    if (doc._type === ASSET_TYPE && typeof doc.hash === 'string')
      assetDocs.set(assetKey(doc.hash, typeof doc.filename === 'string' ? doc.filename : undefined), doc)
  const files = await listDir(path.join(source, 'assets'))
  if (files.length && !config.assets)
    throw new UsageError(
      `The archive has ${plural(files.length, 'asset file')}, and this config has no asset store. Add one with \`assets:\` in vandra.config.`,
    )
  let assetCount = 0
  for (const key of files) {
    if (!SAFE_SEGMENT.test(key))
      throw new UsageError(`The archive file assets/${key} is not named by an asset key.`)
    const bytes = new Uint8Array(await readFile(path.join(source, 'assets', key)))
    const doc = assetDocs.get(key)
    await config.assets!.put(key, bytes, {
      mimeType: typeof doc?.mimeType === 'string' ? doc.mimeType : 'application/octet-stream',
      size: bytes.byteLength,
      ...(typeof doc?.filename === 'string' ? { filename: doc.filename } : {}),
    })
    assetCount++
  }
  // A store that keeps new files private (`staging`) holds every put back until it is published,
  // as core does when an asset document is published. The archive's published assets were public
  // where they came from, so their files are made public here too. Draft-only ones stay private.
  const assets = config.assets
  if (assets?.capabilities.staging && assets.publish) {
    const publicKeys = new Set<string>()
    for (const doc of published)
      if (doc._type === ASSET_TYPE && typeof doc.hash === 'string')
        publicKeys.add(assetKey(doc.hash, typeof doc.filename === 'string' ? doc.filename : undefined))
    for (const key of files) if (publicKeys.has(key)) await assets.publish(key)
  }
  const missing = [...assetDocs.keys()].filter((key) => !files.includes(key))
  if (missing.length)
    warnings.push(
      `${plural(missing.length, 'asset document')} without a file in the archive: ${missing.join(', ')}`,
    )

  const revs = new Map<string, string>()
  const presentPublished = options.overwrite
    ? await existing(
        config,
        published.map((d) => d._id),
        'published',
      )
    : new Set<string>()
  await write(
    config,
    published.map((doc) =>
      presentPublished.has(doc._id)
        ? { op: 'replace', doc, perspective: 'published' }
        : { op: 'create', doc, perspective: 'published' },
    ),
    revs,
  )

  // A draft started from the published copy that was exported is started
  // from the copy just written. A draft whose base was already stale keeps
  // its old base, so publishing it still asks for a review.
  const presentDrafts = options.overwrite
    ? await existing(
        config,
        drafts.map((d) => d._id),
        'draft',
      )
    : new Set<string>()
  await write(
    config,
    drafts.map((draft) => {
      const doc = { ...draft }
      const newRev = revs.get(`published:${doc._id}`)
      if (doc._baseRev !== undefined && newRev && doc._baseRev === manifest.publishedRevs[doc._id])
        doc._baseRev = newRev
      return presentDrafts.has(doc._id)
        ? { op: 'replace', doc, perspective: 'draft' }
        : { op: 'create', doc, perspective: 'draft' }
    }),
    revs,
  )

  return { published: published.length, drafts: drafts.length, assets: assetCount, skippedDrafts, warnings }
}

export async function importCommand(
  config: AnyConfig,
  io: Io,
  dir: string | undefined,
  options: ImportOptions,
): Promise<void> {
  if (!dir) throw new UsageError('Name the export folder to import, as `vandra import <dir>`.')
  const result = await runImport(config, dir, options)
  io.out(
    `Imported ${plural(result.published, 'published document')}, ${plural(result.drafts, 'draft')} and ${plural(result.assets, 'asset file')} into ${config.store.name}.`,
  )
  for (const warning of result.warnings) io.err(`Warning: ${warning}`)
}
