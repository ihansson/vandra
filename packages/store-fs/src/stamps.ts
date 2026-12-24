/**
 * Who changed each copy last, and when, kept out of the content files.
 *
 * `_updatedAt` and `_updatedBy` change on every write, so if they were in the
 * file two git branches that edit one document would always conflict on them,
 * and local actor ids would end up in committed content. The store keeps them
 * here instead, in `stamps.json` inside the state folder, which git ignores.
 *
 * A record names the revision it was made for. A file whose revision no longer
 * matches was changed outside the store (a hand edit, a `git pull`, a fresh
 * clone), so its record is not believed and the stamps are derived from the
 * file instead: see `parseDocument`.
 */
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Perspective } from '@vandracms/core'

export const STAMPS_FILE = 'stamps.json'

export interface Stamp {
  /** The revision of the copy this record was made for. */
  rev: string
  /** `_updatedAt`. */
  at: string
  /** `_updatedBy`. */
  by: string
}

/** Looks up the stamp of one copy, by id and the revision now on disk. */
export type StampLookup = (id: string, rev: string) => Stamp | undefined

type Records = Record<Perspective, Record<string, Stamp>>

interface StampsFile {
  version: 1
  published: Record<string, Stamp>
  draft: Record<string, Stamp>
}

function empty(): Records {
  return { published: {}, draft: {} }
}

function isStamp(value: unknown): value is Stamp {
  const stamp = value as Stamp | null
  return (
    typeof stamp === 'object' &&
    stamp !== null &&
    typeof stamp.rev === 'string' &&
    typeof stamp.at === 'string' &&
    typeof stamp.by === 'string'
  )
}

function parse(text: string): Records {
  const records = empty()
  let value: Partial<StampsFile>
  try {
    value = JSON.parse(text) as Partial<StampsFile>
  } catch {
    // A damaged record costs only the stamps: they are derived from the files again.
    return records
  }
  for (const perspective of ['published', 'draft'] as const) {
    const held = value?.[perspective]
    if (typeof held !== 'object' || held === null) continue
    for (const [id, stamp] of Object.entries(held)) if (isStamp(stamp)) records[perspective][id] = stamp
  }
  return records
}

export class Stamps {
  readonly file: string
  private records: Records = empty()
  /** What the file looked like when it was last read, so another process's writes are noticed. */
  private seen: string | undefined

  constructor(stateDir: string) {
    this.file = path.join(stateDir, STAMPS_FILE)
  }

  /** Read the file again if it changed since it was last read. Cheap when it has not. */
  async refresh(): Promise<void> {
    const info = await stat(this.file).catch(() => undefined)
    const mark = info ? `${info.mtimeMs}:${info.size}` : 'none'
    if (mark === this.seen) return
    const text = info ? await readFile(this.file, 'utf8').catch(() => undefined) : undefined
    this.records = text === undefined ? empty() : parse(text)
    this.seen = mark
  }

  lookup(perspective: Perspective): StampLookup {
    const held = this.records[perspective]
    return (id, rev) => {
      const stamp = held[id]
      return stamp && stamp.rev === rev ? stamp : undefined
    }
  }

  /**
   * Apply changes and write the file. Called under the store's write lock, so
   * the file is read fresh first and no other process writes it meanwhile.
   * `null` removes a record.
   */
  async update(changes: Array<{ perspective: Perspective; id: string; stamp: Stamp | null }>): Promise<void> {
    if (changes.length === 0) return
    this.seen = undefined
    await this.refresh()
    for (const { perspective, id, stamp } of changes) {
      if (stamp) this.records[perspective][id] = stamp
      else delete this.records[perspective][id]
    }
    const sorted = (held: Record<string, Stamp>) =>
      Object.fromEntries(
        Object.keys(held)
          .sort()
          .map((id) => [id, held[id]!]),
      )
    const body: StampsFile = {
      version: 1,
      published: sorted(this.records.published),
      draft: sorted(this.records.draft),
    }
    await mkdir(path.dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, `${JSON.stringify(body)}\n`)
    await rename(temp, this.file)
    this.seen = undefined
  }

  /** Drop the records of documents that are gone. */
  async sweep(keep: (perspective: Perspective, id: string) => boolean): Promise<void> {
    await this.refresh()
    const gone: Array<{ perspective: Perspective; id: string; stamp: null }> = []
    for (const perspective of ['published', 'draft'] as const)
      for (const id of Object.keys(this.records[perspective]))
        if (!keep(perspective, id)) gone.push({ perspective, id, stamp: null })
    await this.update(gone)
  }
}
