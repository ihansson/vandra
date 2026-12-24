/**
 * Upload by reference (spec section 07, "Uploading assets"). Core takes a
 * file's bytes only. Over MCP an agent names the file instead: a path inside
 * the project folder, read here, or an address, downloaded by the server's
 * own address-pinned downloader (`downloadUrl` from `@vandracms/server/node`).
 * Both become the `body` of the operation's input.
 */
import { open, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { VandraError } from '@vandracms/core'

function invalid(message: string, path: string, details?: Record<string, unknown>): VandraError {
  return new VandraError('validation', message, { path: [path], ...(details ? { details } : {}) })
}

function tooLarge(size: number, limit: number, path: string): VandraError {
  return invalid(`The file is larger than the limit of ${limit} bytes.`, path, { size, limit })
}

export interface LoadedFile {
  bytes: Uint8Array
  /** The file's own name, for when the call left `filename` out. */
  filename: string
  mimeType?: string
}

/**
 * Read a file inside `root`. The path may be relative to `root` or absolute.
 * Links are followed before the check, so a link inside the folder that
 * points outside it is refused. Hidden files and folders are refused too.
 */
export async function readProjectFile(root: string, filePath: string, maxSize: number): Promise<LoadedFile> {
  const base = await realpath(root)
  let target: string
  try {
    target = await realpath(isAbsolute(filePath) ? filePath : resolve(base, filePath))
  } catch {
    throw new VandraError('not_found', `There is no file at "${filePath}".`, { path: ['filePath'] })
  }
  const inside = relative(base, target)
  if (inside === '' || inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside))
    throw invalid(
      `"${filePath}" is outside the project folder ${base}. Only files inside it can be uploaded.`,
      'filePath',
      {
        root: base,
      },
    )
  if (inside.split(sep).some((segment) => segment.startsWith('.')))
    throw invalid(
      `"${filePath}" is a hidden file or inside a hidden folder, such as .env or .git. These are never uploaded, because asset folders are often public.`,
      'filePath',
    )
  const info = await stat(target)
  if (!info.isFile()) throw invalid(`"${filePath}" is not a file.`, 'filePath')
  if (info.size > maxSize) throw tooLarge(info.size, maxSize, 'filePath')

  const handle = await open(target, 'r')
  try {
    const bytes = new Uint8Array(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return { bytes: bytes.subarray(0, offset), filename: basename(target) }
  } finally {
    await handle.close()
  }
}
