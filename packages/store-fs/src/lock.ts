/**
 * The lock file (spec section 06, "Single-writer stores"). It is taken for the
 * length of one write and then removed, so the processes of one local project
 * (the Studio, an agent over MCP, a script) take turns instead of overwriting
 * each other. It does not make the store safe across machines.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, stat, unlink, utimes } from 'node:fs/promises'
import { hostname } from 'node:os'
import path from 'node:path'
import { VandraError } from '@vandracms/core'

/**
 * How long a lock may go without a sign of life before it is taken to be left
 * over. This applies only to a lock whose holder cannot be checked: one from
 * another machine, or one that does not say who holds it.
 */
export const STALE_AFTER_MS = 30_000
/** How often a held lock's time is refreshed, so a long write does not look abandoned. */
export const REFRESH_MS = 5_000
const RETRY_MS = 15

interface Holder {
  pid?: number
  host?: string
  token?: string
}

async function readHolder(file: string): Promise<{ holder: Holder | undefined; age: number } | undefined> {
  try {
    const age = Date.now() - (await stat(file)).mtimeMs
    let holder: Holder | undefined
    try {
      const value: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (typeof value === 'object' && value !== null) holder = value as Holder
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      // Not written yet by its owner, or left empty by one that died.
    }
    return { holder, age }
  } catch {
    // Gone already.
    return undefined
  }
}

/**
 * Whether the lock was left behind. On this machine the holder's process is
 * asked for: while it is alive the lock is never taken from it, however long
 * the write takes and however long the machine slept in the middle of it.
 * Age decides only where the process cannot be asked for.
 */
async function staleHolder(file: string): Promise<{ token: string | undefined } | undefined> {
  const found = await readHolder(file)
  if (!found) return undefined
  const { holder, age } = found
  const token = holder?.token
  if (holder && holder.host === hostname() && typeof holder.pid === 'number') {
    if (holder.pid === process.pid) return undefined
    try {
      process.kill(holder.pid, 0)
      return undefined
    } catch (error) {
      // EPERM means the process exists and belongs to someone else.
      return (error as NodeJS.ErrnoException).code === 'ESRCH' ? { token } : undefined
    }
  }
  return age > STALE_AFTER_MS ? { token } : undefined
}

/** Take the lock, waiting up to `timeoutMs` for another process to finish. Returns the release. */
export async function acquireLock(file: string, timeoutMs: number): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true })
  const deadline = Date.now() + timeoutMs
  const token = randomBytes(8).toString('hex')
  for (;;) {
    try {
      const handle = await open(file, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), token }))
      } finally {
        await handle.close()
      }
      const refresh = setInterval(() => {
        const now = new Date()
        void utimes(file, now, now).catch(() => undefined)
      }, REFRESH_MS)
      refresh.unref()
      return async () => {
        clearInterval(refresh)
        // Remove the lock only while it is still this one.
        const now = await readHolder(file)
        if (now?.holder?.token === token) await unlink(file).catch(() => undefined)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const stale = await staleHolder(file)
    if (stale) {
      // Look again before removing it, in case another process took the stale lock over first.
      const now = await readHolder(file)
      if (now && now.holder?.token === stale.token) await unlink(file).catch(() => undefined)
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
