/**
 * The asset operations (spec sections 03, 07 and 09): `assets.upload` puts a
 * file in the asset store and creates its `vandra.asset` document, in that
 * order, and `assets.get` reads one back with its URL.
 *
 * An upload is not published by itself. On a store with drafts the asset
 * document is created as a draft and `documents.publish` publishes it with the
 * first document that uses it. On a store without drafts it is live at once.
 */

import { assetKeyOf } from '../asset-urls.js'
import { ASSET_TYPE, isValidId, type StoredDocument } from '../document.js'
import { VandraError } from '../errors.js'
import { applyPatchSteps } from '../patch/index.js'
import { assetCoreFields } from '../schema/schema.js'
import { type AssetStore, assetKey } from '../store.js'
import { READ_DOCUMENTS } from './access.js'
import { defineOperation, type OperationContext } from './define.js'
import { reservedIds } from './documents/create.js'
import {
  documentOutput,
  fieldsInput,
  idInput,
  issuesOutput,
  readDocumentOutput,
} from './documents/schemas.js'
import {
  ASSET_COMPUTED_FIELDS,
  loadCopies,
  readableIds,
  stamp,
  validateForWrite,
  workingPerspective,
  writeFailure,
  writeLevel,
} from './documents/shared.js'
import { imageSize } from './image-size.js'
import { s } from './input.js'
import { toStoredForm } from './walk.js'

/** Limits on uploads and on file content returned inline. */
export interface UploadOptions {
  /**
   * The largest file `assets.upload` accepts, in bytes. Default 25 MB, the
   * figure spec section 06 gives for the GitHub asset store. The whole file is
   * held in memory while it is hashed, so keep this modest on small servers.
   */
  maxSize?: number
  /** The largest file accepted or returned as base64, in bytes. Default 256 KB. */
  maxBase64?: number
  /**
   * Let upload by URL download from loopback, private and link-local
   * addresses. Default false, on a local server too: an agent misled by
   * something it read could otherwise copy a service on this machine or
   * network into a public folder.
   */
  allowPrivateUrls?: boolean
}

export const DEFAULT_UPLOAD_OPTIONS: Required<UploadOptions> = Object.freeze({
  maxSize: 25 * 1024 * 1024,
  maxBase64: 256 * 1024,
  allowPrivateUrls: false,
})

/** What `assets.upload` takes as the file's bytes when called in process or over HTTP. */
export type UploadBody = Uint8Array | ArrayBuffer | Blob | ReadableStream<Uint8Array>

/** The fields core computes from the file itself, which an upload cannot set. */
const COMPUTED = ASSET_COMPUTED_FIELDS

function invalid(message: string, path: string[], details?: Record<string, unknown>): VandraError {
  return new VandraError('validation', message, { path, ...(details ? { details } : {}) })
}

function tooLarge(size: number, limit: number, path: string): VandraError {
  return invalid(`The file is larger than the limit of ${limit} bytes.`, [path], { size, limit })
}

function isBody(value: unknown): value is UploadBody {
  return (
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    (typeof Blob !== 'undefined' && value instanceof Blob) ||
    (typeof ReadableStream !== 'undefined' && value instanceof ReadableStream)
  )
}

/** Read a body into memory, stopping as soon as it passes the limit. */
async function readBody(body: UploadBody, limit: number): Promise<Uint8Array> {
  if (body instanceof Uint8Array) {
    if (body.byteLength > limit) throw tooLarge(body.byteLength, limit, 'body')
    return body.slice()
  }
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > limit) throw tooLarge(body.byteLength, limit, 'body')
    return new Uint8Array(body.slice(0))
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    if (body.size > limit) throw tooLarge(body.size, limit, 'body')
    return new Uint8Array(await body.arrayBuffer())
  }
  const parts: Uint8Array[] = []
  let length = 0
  const reader = (body as ReadableStream<Uint8Array>).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!(value instanceof Uint8Array)) throw invalid('The body stream must yield bytes.', ['body'])
      length += value.byteLength
      if (length > limit) {
        await reader.cancel().catch(() => {})
        throw tooLarge(length, limit, 'body')
      }
      parts.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const DATA_URL = /^data:([^;,]*)(?:;[^,]*)?;base64,/i

/** Decode base64, or a `data:` URL holding base64, checking the decoded size first. */
function decodeBase64(text: string, limit: number): { bytes: Uint8Array; mimeType?: string } {
  let data = text
  let mimeType: string | undefined
  const prefix = DATA_URL.exec(text)
  if (prefix) {
    data = text.slice(prefix[0].length)
    if (prefix[1]) mimeType = prefix[1].toLowerCase()
  }
  data = data.replace(/\s+/g, '')
  if (data.length % 4 === 1 || !BASE64.test(data)) throw invalid('This is not valid base64.', ['base64'])
  const size = Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  if (size > limit) throw tooLarge(size, limit, 'base64')
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return mimeType ? { bytes, mimeType } : { bytes }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** Common types by extension, for uploads that do not say. Anything else is `application/octet-stream`. */
const MIME_TYPES: Record<string, string> = {
  avif: 'image/avif',
  gif: 'image/gif',
  heic: 'image/heic',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  pdf: 'application/pdf',
  zip: 'application/zip',
  json: 'application/json',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

function extensionOf(filename: string): string | undefined {
  return filename.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1]?.toLowerCase()
}

/** The file's own name, without any folders a browser or a script left in front of it. */
function baseName(filename: string): string {
  return filename.split(/[/\\]/).pop()!.trim()
}

function requireAssets(ctx: OperationContext): AssetStore {
  if (!ctx.assets)
    throw new VandraError('unsupported', `${ctx.operation} needs an asset store, and none is configured.`)
  return ctx.assets
}

/** The asset store key of an asset document. */
export const keyOf = assetKeyOf

/** The URL of an asset's file, through the core's resolver. */
function urlOf(ctx: OperationContext, asset: StoredDocument, published: boolean): Promise<string> {
  return ctx.assetUrl ? ctx.assetUrl(asset, published) : requireAssets(ctx).url(keyOf(asset))
}

/** Whether a published asset other than `exceptId` uses the same file. */
async function publishedElsewhere(ctx: OperationContext, hash: unknown, exceptId: string): Promise<boolean> {
  if (typeof hash !== 'string') return false
  const found = await ctx.engine.execute({
    from: ASSET_TYPE,
    where: { hash: { eq: hash } },
    select: { _id: true },
    perspective: 'published',
    limit: 2,
  })
  return (found.items as Array<{ _id: string }>).some((row) => row._id !== exceptId)
}

/**
 * Make the files of assets that are being published public, on a store that
 * keeps unpublished files private (capability `staging`). Returns a function
 * that undoes it, for when the write that publishes the documents fails.
 */
export async function publishFiles(
  ctx: OperationContext,
  assets: readonly StoredDocument[],
): Promise<() => Promise<void>> {
  const store = ctx.assets
  if (!store?.capabilities.staging || !store.publish || assets.length === 0) return async () => {}
  const done: string[] = []
  for (const asset of assets) {
    const key = keyOf(asset)
    if (done.includes(key) || (await publishedElsewhere(ctx, asset.hash, asset._id))) continue
    await store.publish(key)
    done.push(key)
  }
  return async () => {
    for (const key of done) await store.unpublish?.(key).catch(() => {})
  }
}

/**
 * Make an asset's file private again once its document is no longer
 * published, unless another published asset uses the same file.
 */
export async function unpublishFile(ctx: OperationContext, asset: StoredDocument): Promise<void> {
  const store = ctx.assets
  if (asset._type !== ASSET_TYPE || !store?.capabilities.staging || !store.unpublish) return
  if (await publishedElsewhere(ctx, asset.hash, asset._id)) return
  await store.unpublish(keyOf(asset))
}

/** A file as the asset operations describe it. `key` is where the asset store holds it. */
interface AssetFile {
  filename: string
  mimeType: string
  size: number
  hash: string
  key: string
}

/** Clean up the file name and settle the content type of an upload. */
function describeFile(input: { filename: string; mimeType?: string | undefined }, declared?: string) {
  const filename = baseName(input.filename)
  if (!filename) throw invalid('The file name is empty.', ['filename'])
  const ext = extensionOf(filename)
  const mimeType = (
    input.mimeType ??
    declared ??
    (ext ? MIME_TYPES[ext] : undefined) ??
    'application/octet-stream'
  ).toLowerCase()
  if (!MIME_PATTERN.test(mimeType))
    throw invalid(`"${mimeType}" is not a content type.`, ['mimeType'], { expected: 'type/subtype' })
  return { filename, mimeType }
}

/**
 * The asset the actor can read that already holds this file, as an upload
 * answers it, or undefined. `put` makes sure the file is in the asset store.
 */
async function existingAsset(ctx: OperationContext, file: AssetFile, put?: () => Promise<void>) {
  const found = await ctx.engine.execute({
    from: ASSET_TYPE,
    where: { hash: { eq: file.hash } },
    select: { _id: true },
    perspective: 'draft',
    limit: 20,
  })
  const ids = (found.items as Array<{ _id: string }>).map((row) => row._id)
  for (const copies of await loadCopies(ctx, ids)) {
    const existing = copies.current
    if (!existing || keyOf(existing) !== file.key) continue
    if (!(await readableIds(ctx, [existing], workingPerspective(ctx))).has(existing._id)) continue
    await put?.()
    const live = copies.published !== null || !ctx.capabilities.drafts
    if (live) await publishFiles(ctx, [existing])
    return {
      asset: existing,
      url: await urlOf(ctx, existing, live),
      existing: true,
      incomplete: false,
      issues: [],
    }
  }
  return undefined
}

/** Create the `vandra.asset` document for a file. `put` stores the file, once the document is known to be valid. */
async function createAsset(
  ctx: OperationContext,
  file: AssetFile,
  input: { id?: string | undefined; fields?: Record<string, unknown> | undefined },
  put: () => Promise<void>,
) {
  const { filename, mimeType, hash } = file
  const id = input.id ?? ctx.generateId()
  if (!isValidId(id)) throw invalid(`"${id}" is not a valid document id.`, ['id'])
  if (reservedIds(ctx.schema).has(id)) throw invalid(`The id "${id}" is reserved for a singleton.`, ['id'])
  const [taken] = await loadCopies(ctx, [id])
  if (taken?.current)
    throw new VandraError('already_exists', `The id "${id}" is already taken.`, {
      path: ['id'],
      details: { id },
    })

  const fields = input.fields ?? {}
  for (const name of Object.keys(fields)) {
    if (name.startsWith('_')) throw invalid(`"${name}" is a system field, which core sets.`, ['fields', name])
    if ((COMPUTED as readonly string[]).includes(name))
      throw invalid(`"${name}" is computed from the file and cannot be set.`, ['fields', name])
    if (!Object.hasOwn(assetCoreFields, name) && !Object.hasOwn(ctx.schema.assetFields, name))
      throw invalid(`"${name}" is not a field of assets.`, ['fields', name], {
        expected: `one of: ${[...Object.keys(assetCoreFields), ...Object.keys(ctx.schema.assetFields)]
          .filter((n) => !(COMPUTED as readonly string[]).includes(n))
          .join(', ')}`,
      })
  }
  const base: StoredDocument = {
    _id: id,
    _type: ASSET_TYPE,
    _rev: '',
    _createdAt: '',
    _updatedAt: '',
    _updatedBy: '',
    filename,
    mimeType,
    size: file.size,
    hash,
  }
  const withFields = applyPatchSteps(
    base,
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => ({ set: { path: [name], value } })),
  )
  const doc = stamp(ctx, toStoredForm(ctx.schema, withFields, { defaults: true }), true)

  ctx.access.assertWrite(ctx.operation, { id, type: ASSET_TYPE, stored: null, proposed: doc })
  const { issues } = await validateForWrite(ctx, doc, writeLevel(ctx))

  // The binary first, then the document (spec section 09). A failure in
  // between leaves an unreferenced file, which a later upload reuses.
  // On a store without drafts the asset is live at once, and so is its file.
  await put()
  const live = !ctx.capabilities.drafts
  const undo = live ? await publishFiles(ctx, [doc]) : async () => {}
  const result = await ctx.write([{ op: 'create', doc, perspective: workingPerspective(ctx) }])
  const first = result.results[0]
  if (!result.ok || !first?.ok) {
    await undo()
    throw writeFailure(result, ctx.operation)
  }
  const asset = { ...doc, _rev: first.rev ?? '' }
  ctx.emit('document.created', asset, asset._rev)
  return {
    asset,
    url: await urlOf(ctx, asset, live),
    existing: false,
    incomplete: issues.length > 0,
    issues,
  }
}

const bodyInput = s.custom<UploadBody>({
  jsonSchema: {
    description:
      'The file itself, as bytes or a stream. Only in-process and HTTP callers can pass this. Over JSON, use base64.',
  },
  check: (value) =>
    isBody(value)
      ? undefined
      : 'Expected the file as a Uint8Array, an ArrayBuffer, a Blob or a ReadableStream.',
})

export const upload = defineOperation({
  name: 'assets.upload',
  description:
    'Upload a file. It goes to the asset store under a key derived from its content hash, and a vandra.asset document is created for it. Uploading a file that is already there returns the existing asset. A new upload stays unpublished until the first document that uses it is published. Small files can be passed as base64.',
  input: s.object({
    filename: s.string().min(1).max(255).describe('The original file name, including its extension.'),
    mimeType: s
      .string()
      .optional()
      .describe('The content type, such as image/jpeg. Guessed from the extension when left out.'),
    body: bodyInput.optional(),
    base64: s.string().optional().describe('The file as base64, or a data: URL. For small files only.'),
    id: idInput().optional().describe('Leave out for a generated id.'),
    fields: fieldsInput
      .optional()
      .describe(
        "Values for alt, width, height, lqip and the schema's extra asset fields. filename, mimeType, size and hash are computed from the file.",
      ),
  }),
  output: s.object({
    asset: documentOutput,
    url: s.string().describe('Where the file is served from.'),
    existing: s
      .boolean()
      .describe('True when the same file had been uploaded before and nothing was created.'),
    incomplete: s.boolean().describe('True while the asset does not yet pass complete validation.'),
    issues: issuesOutput.describe('What is left before it can be published.'),
  }),
  permission: 'assets.upload',
  mutates: true,
  binary: true,
  // The result is a draft on a store with drafts.
  readsDrafts: true,
  async run(ctx, input) {
    const assets = requireAssets(ctx)
    const limits = { ...DEFAULT_UPLOAD_OPTIONS, ...ctx.uploads }

    if ((input.body === undefined) === (input.base64 === undefined))
      throw invalid('Pass the file once: as body, or as base64.', [
        input.body === undefined ? 'body' : 'base64',
      ])
    let bytes: Uint8Array
    let declared: string | undefined
    if (input.base64 !== undefined) {
      const decoded = decodeBase64(input.base64, Math.min(limits.maxBase64, limits.maxSize))
      bytes = decoded.bytes
      declared = decoded.mimeType
    } else {
      bytes = await readBody(input.body!, limits.maxSize)
    }

    const { filename, mimeType } = describeFile(input, declared)
    const hash = await sha256(bytes)
    const key = assetKey(hash, filename)

    const file: AssetFile = { filename, mimeType, size: bytes.byteLength, hash, key }
    const put = () => assets.put(key, bytes, { mimeType, size: bytes.byteLength, filename })
    // An image gets its pixel size from the file unless the uploader gave one.
    const given = input.fields ?? {}
    const size =
      mimeType.startsWith('image/') && given.width === undefined && given.height === undefined
        ? imageSize(bytes)
        : undefined
    const fields = size ? { ...size, ...given } : input.fields
    // Re-uploading the same file is a no-op (spec section 03).
    if (input.id === undefined) {
      // The file may have been removed from the asset store by hand. Putting it back is harmless.
      const existing = await existingAsset(ctx, file, put)
      if (existing) return existing
    }
    return createAsset(ctx, file, { ...input, fields }, put)
  },
})

const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/

/** What the two direct-upload operations take to describe the file. */
const fileInput = {
  filename: s.string().min(1).max(255).describe('The original file name, including its extension.'),
  mimeType: s
    .string()
    .optional()
    .describe('The content type, such as image/jpeg. Guessed from the extension when left out.'),
  size: s.number().int().min(1).describe('The size of the file in bytes.'),
  hash: s.string().describe('The SHA-256 of the file, as "sha256:" followed by 64 lowercase hex digits.'),
}

/** The asset store, when it takes direct uploads. */
function requireSignedUpload(
  ctx: OperationContext,
): AssetStore & Required<Pick<AssetStore, 'signedUploadUrl'>> {
  const assets = requireAssets(ctx)
  if (!assets.capabilities.signedUpload || !assets.signedUploadUrl)
    throw new VandraError(
      'unsupported',
      `${ctx.operation} is not available: the "${assets.name}" asset store does not take direct uploads. Use assets.upload.`,
    )
  return assets as AssetStore & Required<Pick<AssetStore, 'signedUploadUrl'>>
}

function describeDirectFile(
  ctx: OperationContext,
  input: { filename: string; mimeType?: string | undefined; size: number; hash: string },
): AssetFile {
  const { filename, mimeType } = describeFile(input)
  if (!HASH_PATTERN.test(input.hash))
    throw invalid('The hash must be "sha256:" followed by 64 lowercase hex digits.', ['hash'])
  const limit = { ...DEFAULT_UPLOAD_OPTIONS, ...ctx.uploads }.maxSize
  if (input.size > limit) throw tooLarge(input.size, limit, 'size')
  return { filename, mimeType, size: input.size, hash: input.hash, key: assetKey(input.hash, filename) }
}

export const requestUpload = defineOperation({
  name: 'assets.requestUpload',
  description:
    'Step one of uploading a file straight to the asset store, so a large file never passes through this server. Send the file name, size and SHA-256. Returns the request to upload the file with (URL, method and headers), or the existing asset when the same file was uploaded before. After uploading, call assets.completeUpload with the same values.',
  input: s.object(fileInput),
  output: s.object({
    existing: s.boolean().describe('True when the same file is already an asset. Nothing needs uploading.'),
    asset: documentOutput.optional().describe('The existing asset.'),
    url: s.string().optional().describe('Where the existing file is served from.'),
    upload: s
      .object({
        url: s.string(),
        method: s.enum(['PUT', 'POST']),
        headers: s.custom<Record<string, string>>({ jsonSchema: { type: 'object' } }),
        expiresAt: s.string().optional(),
      })
      .optional()
      .describe('Send the file as the body of this request, with exactly these headers.'),
  }),
  permission: 'assets.upload',
  // It writes no document, but it hands out the means to store a file.
  mutates: true,
  idempotent: true,
  // An existing asset may be a draft.
  readsDrafts: true,
  async run(ctx, input) {
    const assets = requireSignedUpload(ctx)
    const file = describeDirectFile(ctx, input)
    const existing = await existingAsset(ctx, file)
    // The document is there. Its file may not be, if it was removed by hand: then it is uploaded again.
    if (existing && (await hasFile(assets, file.key)))
      return { existing: true, asset: existing.asset, url: existing.url }
    const upload = await assets.signedUploadUrl(file.key, {
      mimeType: file.mimeType,
      size: file.size,
      filename: file.filename,
      hash: file.hash,
    })
    return {
      existing: false,
      upload: {
        url: upload.url,
        method: upload.method,
        headers: { ...upload.headers },
        ...(upload.expiresAt !== undefined ? { expiresAt: upload.expiresAt } : {}),
      },
    }
  },
})

/** Whether the asset store holds a file under `key`, and its size when the store can say. */
async function hasFile(assets: AssetStore, key: string, size?: number): Promise<boolean> {
  if (assets.stat) {
    const found = await assets.stat(key)
    if (found && size !== undefined && found.size !== size)
      throw invalid(
        `The uploaded file is ${found.size} bytes, not the ${size} bytes that were announced.`,
        ['size'],
        { size: found.size, expected: size },
      )
    return found !== null
  }
  const body = await assets.get(key)
  if (!body) return false
  await body.cancel().catch(() => {})
  return true
}

export const completeUpload = defineOperation({
  name: 'assets.completeUpload',
  description:
    'Step two of a direct upload: after sending the file to the URL from assets.requestUpload, create its vandra.asset document. Takes the same file name, size and hash, plus an optional id and fields. Returns what assets.upload returns.',
  input: s.object({
    ...fileInput,
    id: idInput().optional().describe('Leave out for a generated id.'),
    fields: fieldsInput
      .optional()
      .describe("Values for alt, width, height, lqip and the schema's extra asset fields."),
  }),
  output: s.object({
    asset: documentOutput,
    url: s.string().describe('Where the file is served from.'),
    existing: s
      .boolean()
      .describe('True when the same file had been uploaded before and nothing was created.'),
    incomplete: s.boolean().describe('True while the asset does not yet pass complete validation.'),
    issues: issuesOutput.describe('What is left before it can be published.'),
  }),
  permission: 'assets.upload',
  mutates: true,
  readsDrafts: true,
  async run(ctx, input) {
    const assets = requireSignedUpload(ctx)
    const file = describeDirectFile(ctx, input)
    if (!(await hasFile(assets, file.key, file.size)))
      throw new VandraError(
        'not_found',
        'The file is not in the asset store. Upload it to the URL from assets.requestUpload first.',
        { details: { key: file.key } },
      )
    if (input.id === undefined) {
      const existing = await existingAsset(ctx, file)
      if (existing) return existing
    }
    return createAsset(ctx, file, input, async () => {})
  },
})

export const get = defineOperation({
  name: 'assets.get',
  description:
    'One asset by id: its document and the URL it is served from. Optionally the file itself as base64, for small files. Returns null when the asset does not exist or cannot be read.',
  input: s.object({
    id: idInput(),
    perspective: s
      .enum(['published', 'draft'])
      .optional()
      .describe('Defaults to published. A new upload is a draft until a document using it is published.'),
    content: s
      .enum(['base64', 'stream'])
      .optional()
      .describe('Also return the file: base64 for small files, or stream for in-process callers.'),
  }),
  output: s.object({
    asset: readDocumentOutput,
    url: s.custom<string | null>({ jsonSchema: { type: ['string', 'null'] } }),
    base64: s.string().optional(),
    stream: s
      .custom<ReadableStream<Uint8Array>>({
        jsonSchema: { description: 'The file, for in-process callers.' },
      })
      .optional(),
  }),
  permission: READ_DOCUMENTS,
  mutates: false,
  idempotent: true,
  readsDrafts: (input) => input.perspective === 'draft',
  async run(ctx, input) {
    const assets = requireAssets(ctx)
    const perspective = input.perspective ?? 'published'
    const [copies] = await loadCopies(ctx, [input.id])
    const doc = perspective === 'draft' ? copies?.current : copies?.published
    if (!doc || doc._type !== ASSET_TYPE || !(await readableIds(ctx, [doc], perspective)).has(doc._id))
      return { asset: null, url: null }
    const asset =
      perspective === 'draft' && ctx.capabilities.drafts
        ? { ...doc, _status: copies?.draft ? ('draft' as const) : ('published' as const) }
        : doc
    const key = keyOf(doc)
    const url = await urlOf(ctx, doc, (copies?.published ?? null) !== null || !ctx.capabilities.drafts)
    if (input.content === undefined) return { asset, url }

    const limit = { ...DEFAULT_UPLOAD_OPTIONS, ...ctx.uploads }.maxBase64
    if (input.content === 'base64' && typeof doc.size === 'number' && doc.size > limit)
      throw tooLarge(doc.size, limit, 'content')
    const stream = await assets.get(key)
    if (!stream)
      throw new VandraError('not_found', `The file of asset "${doc._id}" is missing from the asset store.`, {
        details: { id: doc._id, key },
      })
    if (input.content === 'stream') return { asset, url, stream }
    return { asset, url, base64: encodeBase64(await readBody(stream, limit)) }
  },
})
