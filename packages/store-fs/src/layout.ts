/**
 * The folder layout (spec section 06, "The file store") and how one document
 * file is read and written.
 *
 * ```
 * content/<type>/<id>.json          published copies
 * .vandra/drafts/<type>/<id>.json   draft copies
 * ```
 *
 * The path is the location of a document: its folder is the type and its file
 * name is the id. `_rev` is never written. It is derived from the content of
 * the file, so an edit made outside Vandra changes it like any other write,
 * while reformatting the file or converting its line endings does not.
 * `_updatedAt` and `_updatedBy` are not written either: they are kept in the
 * state folder (`stamps.ts`), so parallel branches do not conflict on them.
 */
import { hash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  isValidId,
  type Perspective,
  type StoredDocument,
  stableStringify,
  TYPE_NAME_PATTERN,
  VandraError,
} from '@vandracms/core'

import type { StampLookup } from './stamps.js'

export const EXTENSION = '.json'

/** System fields the store keeps beside the file rather than in it. */
export const STAMP_FIELDS = ['_updatedAt', '_updatedBy'] as const

/** What goes into a file: the document without `_rev`, `_updatedAt` and `_updatedBy`. */
export function contentOf(doc: StoredDocument): Record<string, unknown> {
  const { _rev: _derived, _updatedAt: _at, _updatedBy: _by, ...rest } = doc
  return rest
}

/** Whether a file still carries the stamps, as files written before they moved out do. */
export function hasStampsInFile(value: Record<string, unknown>): boolean {
  return STAMP_FIELDS.some((field) => field in value)
}

/** The actor recorded on a document whose file does not name one, because it was written by hand. */
export const FILE_ACTOR = 'file'

export type Roots = Partial<Record<Perspective, string>>

/** Where each id lives: the type folder of each copy. */
export type Locations = Map<string, Partial<Record<Perspective, string>>>

export interface FsProblem {
  kind: 'id_collision' | 'type_mismatch' | 'invalid_name' | 'invalid_json' | 'invalid_document'
  message: string
  /** The files involved, as absolute paths. */
  files: string[]
  id?: string
}

export function fileOf(root: string, type: string, id: string): string {
  return path.join(root, type, id + EXTENSION)
}

export function isTypeFolder(name: string): boolean {
  return TYPE_NAME_PATTERN.test(name)
}

/** The id a file name stands for, `null` for a file the store ignores, `false` for a bad name. */
export function idOfFileName(name: string): string | null | false {
  if (name.startsWith('.') || !name.endsWith(EXTENSION)) return null
  const id = name.slice(0, -EXTENSION.length)
  return isValidId(id) ? id : false
}

function digest(data: string | Uint8Array): string {
  return hash('sha256', data, 'hex').slice(0, 16)
}

/**
 * The revision of a document: a hash of its JSON in canonical form (sorted
 * keys, no white space), leaving out `_rev` itself. Two files that hold the
 * same document have the same revision however they are laid out.
 */
export function revOfValue(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return digest(stableStringify(value))
  const { _rev: _derived, ...rest } = value as Record<string, unknown>
  return digest(stableStringify(rest))
}

/** The revision of a file. A file that is not JSON has no content to speak of, so its bytes stand in. */
export function revOf(bytes: Uint8Array): string {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return digest(bytes)
  }
  return revOfValue(value)
}

/** The bytes of a document file: pretty-printed JSON with sorted keys, without `_rev` and the stamps. */
export function serialize(doc: StoredDocument): Buffer {
  return Buffer.from(`${stableStringify(contentOf(doc), 2)}\n`)
}

/** The revision a document gets when it is written: the revision of the file `serialize` makes. */
export function revOfDocument(doc: StoredDocument): string {
  return revOfValue(contentOf(doc))
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** The bytes of a file, or `null` when it does not exist. */
export async function readBytes(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

async function entries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

export async function typeFolders(root: string): Promise<string[]> {
  return (await entries(root))
    .filter((entry) => entry.isDirectory() && isTypeFolder(entry.name))
    .map((entry) => entry.name)
}

/**
 * Turn the bytes of a file into a document. The id and type come from the
 * path when the file leaves them out. `_updatedAt` and `_updatedBy` come from
 * the store's record of the last write when it was made for this revision;
 * failing that from the file itself, as files written before they moved out
 * hold them; failing that the file's time and `file` as the actor. A file that
 * disagrees with its own path is an error, because a reference could then
 * mean either document.
 */
export async function parseDocument(
  bytes: Buffer,
  file: string,
  type: string,
  id: string,
  stamps?: StampLookup,
): Promise<StoredDocument> {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new VandraError('validation', `${file} is not valid JSON: ${(error as Error).message}`, {
      details: { file, problem: 'invalid_json' },
    })
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new VandraError('validation', `${file} must hold one JSON object.`, {
      details: { file, problem: 'invalid_document' },
    })
  // Before anything is filled in: the revision is of what the file says.
  const rev = revOfValue(value)
  const doc = value as StoredDocument
  for (const [key, expected] of [
    ['_id', id],
    ['_type', type],
  ] as const) {
    if (doc[key] === undefined) doc[key] = expected
    else if (doc[key] !== expected)
      throw new VandraError(
        'validation',
        `${file} says its ${key} is ${JSON.stringify(doc[key])}, but its path says "${expected}". ` +
          'Rename the file or correct the field.',
        { details: { file, problem: 'invalid_document' } },
      )
  }
  const stamp = stamps?.(id, rev)
  if (stamp) {
    doc._updatedAt = stamp.at
    doc._updatedBy = stamp.by
  }
  if (
    typeof doc._createdAt !== 'string' ||
    typeof doc._updatedAt !== 'string' ||
    typeof doc._updatedBy !== 'string'
  ) {
    const info = await stat(file).catch(() => undefined)
    const changed = (info?.mtime ?? new Date()).toISOString()
    if (typeof doc._updatedAt !== 'string') doc._updatedAt = changed
    if (typeof doc._createdAt !== 'string')
      doc._createdAt =
        info && info.birthtimeMs > 0 && info.birthtimeMs <= info.mtimeMs
          ? info.birthtime.toISOString()
          : doc._updatedAt
    if (typeof doc._updatedBy !== 'string') doc._updatedBy = FILE_ACTOR
  }
  doc._rev = rev
  return doc
}

/** Read one document, or `null` when its file is gone. */
export async function readDocument(
  root: string,
  type: string,
  id: string,
  stamps?: StampLookup,
): Promise<StoredDocument | null> {
  const file = fileOf(root, type, id)
  const bytes = await readBytes(file)
  return bytes ? parseDocument(bytes, file, type, id, stamps) : null
}

export interface Scan {
  locations: Locations
  problems: FsProblem[]
}

/**
 * List both folders without opening a file. This is the id collision check of
 * spec section 03: two files with one id under different types cannot both be
 * the target of a reference, so they are reported with both paths.
 */
export async function scan(roots: Roots): Promise<Scan> {
  const locations: Locations = new Map()
  const problems: FsProblem[] = []
  for (const perspective of ['published', 'draft'] as const) {
    const root = roots[perspective]
    if (!root) continue
    const types = await typeFolders(root)
    const listings = await Promise.all(types.map((type) => entries(path.join(root, type))))
    for (const [index, type] of types.entries()) {
      for (const entry of listings[index]!) {
        if (entry.isDirectory()) continue
        const id = idOfFileName(entry.name)
        if (id === null) continue
        const file = path.join(root, type, entry.name)
        if (id === false) {
          problems.push({
            kind: 'invalid_name',
            message:
              `${file} is not named after a valid id. An id is lowercase letters, digits, "-" and "_", ` +
              'starts with a letter or digit and is at most 128 characters.',
            files: [file],
          })
          continue
        }
        const held = locations.get(id) ?? {}
        const other = held[perspective]
        if (other !== undefined) {
          problems.push({
            kind: 'id_collision',
            id,
            message:
              `Two files share the id "${id}": ${fileOf(root, other, id)} and ${file}. ` +
              'Ids are unique across all types, because a reference stores only the id. Rename one of them.',
            files: [fileOf(root, other, id), file],
          })
          continue
        }
        held[perspective] = type
        locations.set(id, held)
      }
    }
  }
  for (const [id, held] of locations) {
    if (held.published === undefined || held.draft === undefined || held.published === held.draft) continue
    const files = [fileOf(roots.published!, held.published, id), fileOf(roots.draft!, held.draft, id)]
    problems.push({
      kind: 'type_mismatch',
      id,
      message:
        `The draft and the published copy of "${id}" are of different types: ${files[1]} and ${files[0]}. ` +
        'Both copies of a document share one id and one type. Move or remove one of them.',
      files,
    })
  }
  return { locations, problems }
}

/** Where one id is on disk right now, looking in every type folder. Used under the write lock. */
export async function locate(roots: Roots, id: string): Promise<Partial<Record<Perspective, string[]>>> {
  const out: Partial<Record<Perspective, string[]>> = {}
  for (const perspective of ['published', 'draft'] as const) {
    const root = roots[perspective]
    if (!root) continue
    const types = await typeFolders(root)
    const found = await Promise.all(
      types.map((type) =>
        stat(fileOf(root, type, id)).then(
          (info) => info.isFile(),
          () => false,
        ),
      ),
    )
    out[perspective] = types.filter((_type, index) => found[index])
  }
  return out
}

export function refuse(problems: FsProblem[]): never {
  const first = problems[0]!
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more, see details)` : ''
  throw new VandraError('conflict', first.message + more, { details: { problems } })
}
