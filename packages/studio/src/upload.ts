/**
 * Uploading a file (spec section 07). Where the asset store takes direct
 * uploads, the browser hashes the file, asks `assets.requestUpload` for a
 * signed request, sends the file straight to the asset store and then calls
 * `assets.completeUpload`, so a large file never passes through the Vandra
 * server. Otherwise the file goes through `assets.upload`.
 */
import type { BuiltinOutput } from '@vandra/core'
import type { StudioAdapter } from './adapter.js'
import { toStudioError } from './adapter.js'
import type { StudioApi } from './api.js'

export type UploadResult = BuiltinOutput<'assets.upload'>

/** The file's SHA-256 in the form core uses: `sha256:` and 64 lowercase hex digits. */
export async function hashFile(file: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return `sha256:${hex}`
}

export interface UploadFile {
  file: Blob
  filename: string
  mimeType?: string
  fields?: Record<string, unknown>
}

/**
 * Uploads for one Studio. It remembers when the asset store answers that it
 * does not take direct uploads, and then goes through the server from then on.
 */
export class Uploader {
  /** Unknown until the first upload, unless the adapter cannot send files itself. */
  private direct: boolean

  constructor(
    private readonly api: StudioApi,
    private readonly adapter: StudioAdapter,
  ) {
    this.direct = adapter.transfer !== undefined && typeof crypto !== 'undefined' && !!crypto.subtle
  }

  async upload(input: UploadFile): Promise<UploadResult> {
    if (this.direct) {
      const result = await this.directly(input)
      if (result) return result
    }
    return this.api['assets.upload']({
      filename: input.filename,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      body: input.file,
      ...(input.fields ? { fields: input.fields } : {}),
    })
  }

  /** `undefined` when the asset store turns out not to take direct uploads. */
  private async directly(input: UploadFile): Promise<UploadResult | undefined> {
    const file = {
      filename: input.filename,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      size: input.file.size,
      hash: await hashFile(input.file),
    }
    let requested: BuiltinOutput<'assets.requestUpload'>
    try {
      requested = await this.api['assets.requestUpload'](file)
    } catch (error) {
      const failed = toStudioError(error)
      // An asset store without signed uploads, or a server without the operation.
      if (failed.code === 'unsupported' || (failed.code === 'not_found' && failed.details?.operation)) {
        this.direct = false
        return undefined
      }
      throw failed
    }
    if (requested.existing && requested.asset)
      return {
        asset: requested.asset,
        url: requested.url ?? '',
        existing: true,
        incomplete: false,
        issues: [],
      }
    if (!requested.upload) throw new Error('The server gave no address to upload the file to.')
    await this.adapter.transfer!(requested.upload, input.file)
    // The server never sees the bytes of a direct upload, so the browser measures an image for it.
    const fields = await withImageSize(input)
    return this.api['assets.completeUpload']({
      ...file,
      ...(fields ? { fields } : {}),
    })
  }
}

/**
 * The upload's fields with the image's pixel size added, when it is an image
 * the browser can decode and no size was given. On `assets.upload` the
 * server reads the size from the file itself.
 */
async function withImageSize(input: UploadFile): Promise<Record<string, unknown> | undefined> {
  const type = input.mimeType ?? input.file.type
  const given = input.fields
  if (
    !type.startsWith('image/') ||
    type === 'image/svg+xml' ||
    given?.width !== undefined ||
    given?.height !== undefined ||
    typeof createImageBitmap !== 'function'
  )
    return given
  try {
    const bitmap = await createImageBitmap(input.file)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return { ...size, ...given }
  } catch {
    return given
  }
}
