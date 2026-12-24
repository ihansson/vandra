/**
 * The write journal. A write to several files cannot be made in one step, so
 * a process killed between two renames would leave half of it. Before the
 * first rename the store notes the whole write here, and removes the note
 * when the last file is in place. A note found later is a write that was cut
 * short, and whoever takes the lock next finishes it.
 *
 * The new files are complete under temporary names before the note is
 * written, so finishing a write is only renames and removals, and doing them
 * twice does no harm. The note guards against a process that dies, not
 * against a power cut: nothing is forced to the disk.
 */
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isValidId, type Perspective } from '@vandracms/core'
import { fileOf, isTypeFolder, type Roots } from './layout.js'

export interface JournalPut {
  perspective: Perspective
  type: string
  id: string
  /** The name of the temporary file, in the folder of the document. */
  temp: string
}

export interface JournalRemoval {
  perspective: Perspective
  type: string
  id: string
}

export interface Journal {
  puts: JournalPut[]
  removals: JournalRemoval[]
}

const TEMP_NAME = /^\.[a-z0-9_-]+\.[0-9a-f]+\.tmp$/

export function tempName(id: string, suffix: string): string {
  return `.${id}.${suffix}.tmp`
}

/** Note a write that is about to be put in place. The note itself appears in one step. */
export async function writeJournal(file: string, journal: Journal): Promise<void> {
  const temp = `${file}.tmp`
  await writeFile(temp, JSON.stringify(journal))
  await rename(temp, file)
}

export async function clearJournal(file: string): Promise<void> {
  await rm(file, { force: true })
}

function sound(roots: Roots, entry: JournalRemoval): string | undefined {
  const root = roots[entry.perspective]
  if (!root || typeof entry.id !== 'string' || !isValidId(entry.id)) return undefined
  if (typeof entry.type !== 'string' || !isTypeFolder(entry.type)) return undefined
  return root
}

/**
 * Finish a write that was cut short, if there is one. Returns whether there
 * was. Called under the write lock.
 */
export async function replayJournal(file: string, roots: Roots): Promise<boolean> {
  let journal: Journal
  try {
    journal = JSON.parse(await readFile(file, 'utf8')) as Journal
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    // A note that cannot be read names no write to finish.
    await clearJournal(file)
    return true
  }
  for (const put of Array.isArray(journal?.puts) ? journal.puts : []) {
    const root = sound(roots, put)
    if (!root || typeof put.temp !== 'string' || !TEMP_NAME.test(put.temp)) continue
    const target = fileOf(root, put.type, put.id)
    // A temporary file that is gone was already renamed before the process died.
    await rename(path.join(path.dirname(target), put.temp), target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  for (const removal of Array.isArray(journal?.removals) ? journal.removals : []) {
    const root = sound(roots, removal)
    if (root) await rm(fileOf(root, removal.type, removal.id), { force: true })
  }
  await clearJournal(file)
  return true
}
