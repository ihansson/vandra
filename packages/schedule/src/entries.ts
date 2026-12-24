/**
 * Where schedules are kept: `schedule.entry` documents in the published copy
 * of the site's own store. The plugin writes to the store directly, as the
 * webhooks outbox does, so these writes appear in no history, fire no hooks
 * and send no webhooks.
 */
import type { Actor, DocumentStore, StoredDocument } from '@vandracms/core'
import { ENTRY_TYPE, PLUGIN_NAME, type ScheduleAction, type ScheduleStatus } from './schema.js'

export interface ScheduleEntry {
  id: string
  action: ScheduleAction
  /** Published or unpublished together, in one operation where the action allows. */
  documents: string[]
  /** When it is due, as a UTC datetime. */
  at: string
  status: ScheduleStatus
  /** Who scheduled it. The action runs as them, with the access rules of the day it runs. */
  actor: Actor
  createdAt: string
  attempts: number
  /** While a run is carrying it out, when that run gives it up. Also the time of the next retry. */
  leaseUntil?: string
  lastAttemptAt?: string
  lastError?: string
  /** The error code of the last failure, such as `validation`. */
  errorCode?: string
  doneAt?: string
}

const FIELDS = [
  'action',
  'documents',
  'at',
  'status',
  'actor',
  'attempts',
  'leaseUntil',
  'lastAttemptAt',
  'lastError',
  'errorCode',
  'doneAt',
] as const

function fromDocument(doc: StoredDocument): ScheduleEntry | undefined {
  if (doc._type !== ENTRY_TYPE) return undefined
  const entry: Record<string, unknown> = { id: doc._id, createdAt: doc._createdAt }
  for (const field of FIELDS) if (doc[field] !== undefined && doc[field] !== null) entry[field] = doc[field]
  return entry as unknown as ScheduleEntry
}

function toDocument(entry: ScheduleEntry, updatedAt: string): StoredDocument {
  const doc: StoredDocument = {
    _id: entry.id,
    _type: ENTRY_TYPE,
    _rev: '',
    _createdAt: entry.createdAt,
    _updatedAt: updatedAt,
    _updatedBy: `system:${PLUGIN_NAME}`,
  }
  for (const field of FIELDS) if (entry[field] !== undefined) doc[field] = entry[field]
  return doc
}

const WRITE = { actor: `system:${PLUGIN_NAME}`, operation: 'schedule.run', history: false }
const READ = { perspective: 'published' as const }

export interface StoredEntry {
  entry: ScheduleEntry
  rev: string
}

/** The entries of one store. Every read lists the type, which is small: done and failed ones are pruned. */
export function entryStore(store: () => DocumentStore) {
  async function all(): Promise<StoredEntry[]> {
    const found: StoredEntry[] = []
    for await (const doc of store().list(ENTRY_TYPE, READ)) {
      const entry = fromDocument(doc)
      if (entry) found.push({ entry, rev: doc._rev })
    }
    return found
  }

  async function get(id: string): Promise<StoredEntry | undefined> {
    const [doc] = await store().get([id], READ)
    const entry = doc ? fromDocument(doc) : undefined
    return entry && doc ? { entry, rev: doc._rev } : undefined
  }

  /** Write an entry. With `ifRev`, only over that revision: false when someone else wrote it first. */
  async function put(entry: ScheduleEntry, updatedAt: string, ifRev?: string): Promise<boolean> {
    const doc = toDocument(entry, updatedAt)
    const result = await store().write(
      [{ op: 'replace', doc, perspective: 'published', ...(ifRev !== undefined ? { ifRev } : {}) }],
      WRITE,
    )
    if (result.ok) return true
    const last = result.results.at(-1) as { ok: boolean; code?: string } | undefined
    if (last && !last.ok && last.code === 'conflict') return false
    throw new Error(`The schedule "${entry.id}" could not be saved.`)
  }

  async function create(entry: ScheduleEntry): Promise<void> {
    const result = await store().write(
      [{ op: 'create', doc: toDocument(entry, entry.createdAt), perspective: 'published' }],
      WRITE,
    )
    if (!result.ok) throw new Error(`The schedule "${entry.id}" could not be saved.`)
  }

  async function remove(id: string, ifRev?: string): Promise<boolean> {
    const result = await store().write(
      [{ op: 'delete', id, perspective: 'published', ...(ifRev ? { ifRev } : {}) }],
      WRITE,
    )
    return result.ok
  }

  return { all, get, put, create, remove }
}

export type EntryStore = ReturnType<typeof entryStore>
