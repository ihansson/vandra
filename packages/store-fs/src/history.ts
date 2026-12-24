/**
 * The local revision log (capability `history`).
 *
 * ```
 * .vandra/history/<id>.jsonl   one line per write to the document, oldest first
 * ```
 *
 * Git cannot be this store's history: the store never commits, and drafts are
 * in a folder git ignores. So the store keeps its own record of recent
 * revisions beside the drafts. It is what `documents.history` and
 * `documents.restore` read, and what a Markdown write against an older
 * revision is merged with. Like drafts it is local to one machine.
 *
 * The log is written under the store's write lock and read without it. A line
 * is appended whole, and trimming replaces the file in one rename, so a reader
 * sees a complete file with at most an unfinished last line, which it skips.
 */
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type HistoryEntry, isValidId, type Perspective } from '@vandracms/core'

export interface HistoryOptions {
  /** How many of the newest revisions of each document are always kept. Default 100. */
  keep?: number
  /**
   * How many days older revisions are kept for, thinned to the last one of
   * each hour. Also how long the log of a deleted document is kept. Default 30.
   */
  days?: number
}

/** A line of the log: a history entry and which copy it was written to. */
export interface LogLine extends HistoryEntry {
  perspective: Perspective
}

/** The operation recorded for a revision the store found on disk and had no record of. */
export const EXTERNAL_OPERATION = 'external'

const EXTENSION = '.jsonl'
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** How far a log may grow past `keep` before it is trimmed, so that trimming is not done on every write. */
const SLACK = 32
/** How many logs are written to at once. */
const APPEND_BATCH = 64

function parse(text: string): LogLine[] {
  const lines: LogLine[] = []
  for (const raw of text.split('\n')) {
    if (raw === '') continue
    try {
      const value = JSON.parse(raw) as LogLine
      if (typeof value === 'object' && value !== null && typeof value.rev === 'string') lines.push(value)
    } catch {
      // An unfinished or damaged line. The rest of the log is still good.
    }
  }
  return lines
}

/**
 * Which lines to keep, given them oldest first: the newest `keep`, and of the
 * older ones the last of each hour for `days` days.
 */
export function retain(lines: LogLine[], keep: number, days: number, now = Date.now()): LogLine[] {
  const recentFrom = Math.max(0, lines.length - keep)
  return lines.filter((line, index) => {
    if (index >= recentFrom) return true
    const time = Date.parse(line.time)
    if (Number.isNaN(time) || now - time > days * DAY_MS) return false
    const next = Date.parse(lines[index + 1]!.time)
    return Math.floor(time / HOUR_MS) !== Math.floor(next / HOUR_MS)
  })
}

export class HistoryLog {
  readonly keep: number
  readonly days: number
  /** What this process knows of each log it has touched: its length, the revisions in it, and how many lines it added since the last trim. */
  private readonly known = new Map<string, { count: number; revs: Set<string>; added: number }>()

  constructor(
    private readonly dir: string,
    options: HistoryOptions = {},
  ) {
    this.keep = Math.max(1, Math.floor(options.keep ?? 100))
    this.days = Math.max(0, options.days ?? 30)
  }

  private fileOf(id: string): string {
    return path.join(this.dir, id + EXTENSION)
  }

  private async load(id: string): Promise<LogLine[]> {
    let lines: LogLine[] = []
    try {
      lines = parse(await readFile(this.fileOf(id), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.known.set(id, { count: lines.length, revs: new Set(lines.map((line) => line.rev)), added: 0 })
    return lines
  }

  /** The entries of one document, newest first. */
  async read(id: string): Promise<HistoryEntry[]> {
    // The id names a file, so anything that is not an id has no history.
    if (!isValidId(id)) return []
    return (await this.load(id)).reverse().map(({ perspective: _perspective, ...entry }) => entry)
  }

  /**
   * Whether the log holds the content of this revision. Another process may
   * have written it, so a miss is checked against the file before it is believed.
   */
  async has(id: string, rev: string): Promise<boolean> {
    if (this.known.get(id)?.revs.has(rev)) return true
    await this.load(id)
    return this.known.get(id)!.revs.has(rev)
  }

  /** Add lines, in the order they happened. Called under the store's write lock. */
  async append(lines: LogLine[]): Promise<void> {
    if (lines.length === 0) return
    const byId = new Map<string, LogLine[]>()
    for (const line of lines) byId.set(line.id, [...(byId.get(line.id) ?? []), line])
    await mkdir(this.dir, { recursive: true })
    // Each document has its own file, so a write to many documents adds to them side by side.
    const ids = [...byId]
    for (let start = 0; start < ids.length; start += APPEND_BATCH)
      await Promise.all(ids.slice(start, start + APPEND_BATCH).map(([id, added]) => this.add(id, added)))
  }

  private async add(id: string, added: LogLine[]): Promise<void> {
    if (!this.known.has(id)) await this.load(id)
    const known = this.known.get(id)!
    await appendFile(this.fileOf(id), added.map((line) => `${JSON.stringify(line)}\n`).join(''))
    known.count += added.length
    known.added += added.length
    for (const line of added) known.revs.add(line.rev)
    // Thinned older lines can keep a log above `keep`, so it is trimmed again only after it has grown.
    if (known.count > this.keep + SLACK && known.added >= SLACK) await this.trim(id)
  }

  private async trim(id: string): Promise<void> {
    const kept = retain(await this.load(id), this.keep, this.days)
    const file = this.fileOf(id)
    const temp = `${file}.tmp`
    await writeFile(temp, kept.map((line) => `${JSON.stringify(line)}\n`).join(''))
    await rename(temp, file)
    this.known.set(id, { count: kept.length, revs: new Set(kept.map((line) => line.rev)), added: 0 })
  }

  /**
   * Remove the logs of documents that no longer exist and were last written
   * more than `days` days ago. Until then a deleted document can be restored.
   */
  async sweep(exists: (id: string) => boolean, now = Date.now()): Promise<void> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch {
      return
    }
    await Promise.all(
      names.map(async (name) => {
        const file = path.join(this.dir, name)
        const id = name.endsWith(EXTENSION) ? name.slice(0, -EXTENSION.length) : undefined
        if (id !== undefined && exists(id)) return
        const info = await stat(file).catch(() => undefined)
        if (!info?.isFile() || now - info.mtimeMs <= this.days * DAY_MS) return
        // What is left here is a log of a document that is gone, or a temporary file of a trim that died.
        if (id === undefined && !name.endsWith('.tmp')) return
        await rm(file, { force: true }).catch(() => undefined)
        if (id !== undefined) this.known.delete(id)
      }),
    )
  }
}
