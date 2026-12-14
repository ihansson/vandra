/**
 * The lock file (spec section 06, "Single-writer stores"). It is taken for the
 * length of one write and then removed, so the processes of one local project
 * (the Studio, an agent over MCP, a script) take turns instead of overwriting
 * each other. It does not make the store safe across machines.
 */
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises'
import { hostname } from 'node:os'
import path from 'node:path'
import { VandraError } from '@vandra/core'

/** A lock older than this is taken to be left over from a process that died. */
const STALE_AFTER_MS = 30_000
const RETRY_MS = 15

interface Holder {
  pid?: number
  host?: string
}

async function isStale(file: string): Promise<boolean> {
  let holder: Holder = {}
  let age: number
  try {
    age = Date.now() - (await stat(file)).mtimeMs
    holder = JSON.parse(await readFile(file, 'utf8')) as Holder
  } catch (error) {
    // Gone already, or caught half written by its owner.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    return false
  }
  if (age > STALE_AFTER_MS) return true
  if (holder.host !== hostname() || typeof holder.pid !== 'number') return false
  if (holder.pid === process.pid) return false
  try {
    process.kill(holder.pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** Take the lock, waiting up to `timeoutMs` for another process to finish. Returns the release. */
export async function acquireLock(file: string, timeoutMs: number): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const handle = await open(file, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname() }))
      } finally {
        await handle.close()
      }
      return async () => {
        await unlink(file).catch(() => undefined)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    if (await isStale(file)) {
      await unlink(file).catch(() => undefined)
      continue
    }
    if (Date.now() >= deadline)
      throw new VandraError(
        'conflict',
        `Another process is writing to this content folder and did not finish within ${timeoutMs} ms. ` +
          `If no other process is running, delete ${file}.`,
        { details: { lock: file } },
      )
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  }
}
