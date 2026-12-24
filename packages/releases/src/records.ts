/**
 * Where releases are kept: `releases.release` documents in the published copy
 * of the site's own store, one per release. They are written straight to the
 * store, as schedules and comment threads are, so they appear in no
 * document's history, run no validation and are never drafts. The operations
 * write through their context, so `committed` hooks (and so
 * `@vandracms/webhooks`) hear of them; the plugin's own hooks write to the store.
 */
import type { DocumentStore, Mutation, StoredDocument, WriteResult } from '@vandracms/core'
import { PLUGIN_NAME, RELEASE_TYPE, STORED_STATES, type StoredState } from './schema.js'

export interface Release {
  id: string
  title: string
  description?: string
  documents: string[]
  state: StoredState
  publishAt?: string
  schedule?: string
  createdBy: string
  createdByName?: string
  createdAt: string
  updatedAt: string
  publishedAt?: string
  publishedBy?: string
  publishedByName?: string
  archivedAt?: string
  lastError?: string
  errorCode?: string
  applied?: string[]
}

export interface StoredRelease {
  release: Release
  rev: string
}

const OPTIONAL = [
  'description',
  'publishAt',
  'schedule',
  'createdByName',
  'publishedAt',
  'publishedBy',
  'publishedByName',
  'archivedAt',
  'lastError',
  'errorCode',
] as const

export function fromDocument(doc: StoredDocument | null | undefined): StoredRelease | undefined {
  if (
    !doc ||
    doc._type !== RELEASE_TYPE ||
    typeof doc.title !== 'string' ||
    !Array.isArray(doc.documents) ||
    !(STORED_STATES as readonly unknown[]).includes(doc.state)
  )
    return undefined
  const release: Release = {
    id: doc._id,
    title: doc.title,
    documents: (doc.documents as unknown[]).filter((id): id is string => typeof id === 'string'),
    state: doc.state as StoredState,
    createdBy: typeof doc.createdBy === 'string' ? doc.createdBy : '',
    createdAt: doc._createdAt,
    updatedAt: doc._updatedAt,
  }
  for (const field of OPTIONAL) if (typeof doc[field] === 'string') release[field] = doc[field] as string
  if (Array.isArray(doc.applied))
    release.applied = (doc.applied as unknown[]).filter((id): id is string => typeof id === 'string')
  return { release, rev: doc._rev }
}

export function toDocument(release: Release): StoredDocument {
  const doc: StoredDocument = {
    _id: release.id,
    _type: RELEASE_TYPE,
    _rev: '',
    _createdAt: release.createdAt,
    _updatedAt: release.updatedAt,
    _updatedBy: `system:${PLUGIN_NAME}`,
    title: release.title,
    documents: release.documents,
    state: release.state,
    createdBy: release.createdBy,
  }
  for (const field of OPTIONAL) if (release[field] !== undefined) doc[field] = release[field]
  if (release.applied?.length) doc.applied = release.applied
  return doc
}

export type Write = (mutations: Mutation[]) => Promise<WriteResult>

const PUBLISHED = { perspective: 'published' as const }
/** `@vandracms/schedule`'s document type, written out so that this package does not depend on it. */
const SCHEDULE_TYPE = 'schedule.entry'

/** The releases of one store. Every read lists the type, which stays small: a site has tens of releases, not thousands. */
export function releaseStore(store: () => DocumentStore, scheduling: () => boolean) {
  /**
   * Whether an open release is scheduled, and for when, is what its schedule
   * says, not what the release remembers: a schedule can be moved, cancelled
   * or dropped with a revoked token without the release being asked. One
   * whose schedule is gone is an open release with no time.
   */
  async function current(found: StoredRelease[]): Promise<StoredRelease[]> {
    const timed = found.filter(({ release }) => release.state === 'open' && release.schedule)
    if (!timed.length || !scheduling()) return found
    const entries = await store().get(
      timed.map(({ release }) => release.schedule as string),
      PUBLISHED,
    )
    timed.forEach(({ release }, index) => {
      const entry = entries[index]
      if (entry?._type === SCHEDULE_TYPE) {
        if (typeof entry.at === 'string') release.publishAt = entry.at
        return
      }
      delete release.schedule
      delete release.publishAt
    })
    return found
  }

  async function all(): Promise<StoredRelease[]> {
    const found: StoredRelease[] = []
    for await (const doc of store().list(RELEASE_TYPE, PUBLISHED)) {
      const stored = fromDocument(doc)
      if (stored) found.push(stored)
    }
    return current(found)
  }

  async function one(id: string): Promise<StoredRelease | undefined> {
    const [doc] = await store().get([id], PUBLISHED)
    const stored = fromDocument(doc)
    return stored && (await current([stored]))[0]
  }

  /** The open release that holds a document, if one does. */
  async function holding(documentId: string): Promise<StoredRelease | undefined> {
    return (await all()).find(
      ({ release }) => release.state === 'open' && release.documents.includes(documentId),
    )
  }

  /** Write a release. Over `ifRev` when given: false when someone else wrote it first. */
  async function put(write: Write, release: Release, ifRev?: string): Promise<boolean> {
    const result = await write([
      {
        op: ifRev === undefined ? 'create' : 'replace',
        doc: toDocument(release),
        ...PUBLISHED,
        ...(ifRev !== undefined ? { ifRev } : {}),
      },
    ])
    if (result.ok) return true
    const last = result.results.at(-1) as { ok: boolean; code?: string } | undefined
    if (last && !last.ok && (last.code === 'conflict' || last.code === 'already_exists')) return false
    throw new Error(`The release "${release.id}" could not be saved.`)
  }

  return { all, one, holding, put }
}

export type ReleaseStore = ReturnType<typeof releaseStore>
