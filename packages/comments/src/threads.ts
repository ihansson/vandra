/**
 * Where threads are kept: `comments.thread` documents in the published copy
 * of the site's own store, one per thread. They are written straight to the
 * store, as schedules are, so they appear in no document's history, run no
 * validation and are never drafts. The operations write through their
 * context, so `committed` hooks (and so `@vandracms/webhooks`) hear of them.
 */
import type { Mutation, Path, QueryEngine, StoredDocument, WriteResult } from '@vandracms/core'
import { PLUGIN_NAME, THREAD_TYPE } from './schema.js'
import { isPath } from './text.js'

export interface StoredMessage {
  _key: string
  author: string
  authorName?: string
  at: string
  text: string
  mentions?: string[]
  editedAt?: string
}

export interface Thread {
  id: string
  /** The document the thread is about. */
  document: string
  documentType?: string
  /** The field, with `{ _key }` for an item of a list. Left out for the whole document. */
  field?: Path
  messages: StoredMessage[]
  resolved: boolean
  resolvedBy?: string
  resolvedByName?: string
  resolvedAt?: string
  createdAt: string
  updatedAt: string
}

export interface StoredThread {
  thread: Thread
  rev: string
}

export function fromDocument(doc: StoredDocument | null | undefined): StoredThread | undefined {
  if (!doc || doc._type !== THREAD_TYPE || typeof doc.document !== 'string' || !Array.isArray(doc.messages))
    return undefined
  const thread: Thread = {
    id: doc._id,
    document: doc.document,
    messages: (doc.messages as StoredMessage[]).filter(
      (message) =>
        message &&
        typeof message._key === 'string' &&
        typeof message.author === 'string' &&
        typeof message.text === 'string',
    ),
    resolved: doc.resolved === true,
    createdAt: doc._createdAt,
    updatedAt: doc._updatedAt,
  }
  if (typeof doc.documentType === 'string') thread.documentType = doc.documentType
  if (isPath(doc.field)) thread.field = doc.field
  if (typeof doc.resolvedBy === 'string') thread.resolvedBy = doc.resolvedBy
  if (typeof doc.resolvedByName === 'string') thread.resolvedByName = doc.resolvedByName
  if (typeof doc.resolvedAt === 'string') thread.resolvedAt = doc.resolvedAt
  return { thread, rev: doc._rev }
}

export function toDocument(thread: Thread): StoredDocument {
  return {
    _id: thread.id,
    _type: THREAD_TYPE,
    _rev: '',
    _createdAt: thread.createdAt,
    _updatedAt: thread.updatedAt,
    _updatedBy: `system:${PLUGIN_NAME}`,
    document: thread.document,
    ...(thread.documentType ? { documentType: thread.documentType } : {}),
    ...(thread.field ? { field: thread.field } : {}),
    messages: thread.messages,
    resolved: thread.resolved,
    ...(thread.resolvedBy ? { resolvedBy: thread.resolvedBy } : {}),
    ...(thread.resolvedByName ? { resolvedByName: thread.resolvedByName } : {}),
    ...(thread.resolvedAt ? { resolvedAt: thread.resolvedAt } : {}),
  }
}

type Write = (mutations: Mutation[]) => Promise<WriteResult>

const PUBLISHED = { perspective: 'published' as const }

/** The threads of one store, read through the query engine and written with `write`. */
export function threadStore(engine: () => QueryEngine, get: (id: string) => Promise<StoredDocument | null>) {
  /** Every thread about one document, oldest first. The engine applies no access rules. */
  async function about(document: string): Promise<StoredThread[]> {
    const found: StoredThread[] = []
    let cursor: string | undefined
    do {
      const page = await engine().execute(
        engine().check({
          from: THREAD_TYPE,
          where: { document },
          orderBy: [{ field: '_createdAt' }, { field: '_id' }],
          perspective: 'published',
          raw: true,
          limit: 500,
          ...(cursor ? { cursor } : {}),
        }),
      )
      for (const item of page.items as StoredDocument[]) {
        const stored = fromDocument(item)
        if (stored) found.push(stored)
      }
      cursor = page.cursor ?? undefined
    } while (cursor)
    return found
  }

  async function one(id: string): Promise<StoredThread | undefined> {
    return fromDocument(await get(id))
  }

  /** Write a thread. Over `ifRev` when given: false when someone else wrote it first. */
  async function put(write: Write, thread: Thread, ifRev?: string): Promise<boolean> {
    const result = await write([
      {
        op: ifRev === undefined ? 'create' : 'replace',
        doc: toDocument(thread),
        ...PUBLISHED,
        ...(ifRev !== undefined ? { ifRev } : {}),
      },
    ])
    if (result.ok) return true
    const last = result.results.at(-1) as { ok: boolean; code?: string } | undefined
    if (last && !last.ok && (last.code === 'conflict' || last.code === 'already_exists')) return false
    throw new Error(`The comment thread "${thread.id}" could not be saved.`)
  }

  async function remove(write: Write, ids: readonly string[]): Promise<void> {
    if (ids.length) await write(ids.map((id) => ({ op: 'delete' as const, id, ...PUBLISHED })))
  }

  return { about, one, put, remove }
}

export type ThreadStore = ReturnType<typeof threadStore>
