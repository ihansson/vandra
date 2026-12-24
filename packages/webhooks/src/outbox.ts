/**
 * Where deliveries wait. A delivery is written to the outbox before the
 * write's operation returns, so an event is never lost once the caller has
 * heard back, and it stays there until it is delivered or given up on.
 *
 * - `memoryOutbox()` keeps deliveries in the process. Right for a server that
 *   keeps running, and for tests. A restart loses what was still waiting.
 * - `storeOutbox()` keeps them as `webhooks.delivery` documents in the
 *   site's own store, so retries survive restarts and serverless functions.
 */
import { type Core, type DocumentStore, type StoredDocument, VandraError } from '@vandracms/core'
import { DELIVERY_TYPE, type DeliveryStatus } from './schema.js'

export interface Delivery {
  /** Also the `webhook-id` header, the same on every retry. */
  id: string
  endpoint: string
  event: string
  documentId: string
  documentType: string
  body: string
  status: DeliveryStatus
  attempts: number
  createdAt: string
  /** When it may next be sent. While a process is sending it, the end of that process's lease. */
  nextAttemptAt?: string
  lastAttemptAt?: string
  lastStatus?: number
  lastError?: string
  deliveredAt?: string
}

export interface ListOptions {
  status?: DeliveryStatus
  endpoint?: string
  documentId?: string
  limit: number
}

export interface WebhookOutbox {
  /** `memory` or `store`. A `store` outbox needs the plugin's schema half. */
  readonly kind: string
  /** Called once at startup with the core instance, so an outbox can use the config's own store. */
  bind?(core: Pick<Core, 'store'>): void
  add(deliveries: readonly Delivery[]): Promise<void>
  /**
   * Pending deliveries due at `now`, oldest first, at most `limit`. Each is
   * claimed until `leaseUntil`, so another process running at the same time
   * does not send it too.
   */
  claim(now: string, leaseUntil: string, limit: number): Promise<Delivery[]>
  save(delivery: Delivery): Promise<void>
  get(id: string): Promise<Delivery | undefined>
  /** Newest first. */
  list(options: ListOptions): Promise<Delivery[]>
  /** Remove delivered and failed deliveries last touched before `before`. Returns how many. */
  prune(before: string): Promise<number>
}

function due(delivery: Delivery, now: string): boolean {
  return delivery.status === 'pending' && (delivery.nextAttemptAt ?? '') <= now
}

function matches(delivery: Delivery, options: ListOptions): boolean {
  return (
    (options.status === undefined || delivery.status === options.status) &&
    (options.endpoint === undefined || delivery.endpoint === options.endpoint) &&
    (options.documentId === undefined || delivery.documentId === options.documentId)
  )
}

function finished(delivery: Delivery, before: string): boolean {
  return delivery.status !== 'pending' && (delivery.lastAttemptAt ?? delivery.createdAt) < before
}

const oldestFirst = (a: Delivery, b: Delivery) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

export interface MemoryOutboxOptions {
  /** The most deliveries kept. The oldest finished ones go first. Default 1000. */
  max?: number
}

export function memoryOutbox(options: MemoryOutboxOptions = {}): WebhookOutbox {
  const max = options.max ?? 1000
  const deliveries = new Map<string, Delivery>()
  const copy = (delivery: Delivery): Delivery => ({ ...delivery })

  function trim() {
    if (deliveries.size <= max) return
    for (const delivery of [...deliveries.values()].sort(oldestFirst)) {
      if (deliveries.size <= max) return
      if (delivery.status !== 'pending') deliveries.delete(delivery.id)
    }
  }

  return {
    kind: 'memory',
    async add(list) {
      for (const delivery of list) deliveries.set(delivery.id, copy(delivery))
      trim()
    },
    async claim(now, leaseUntil, limit) {
      const claimed: Delivery[] = []
      for (const delivery of [...deliveries.values()].filter((one) => due(one, now)).sort(oldestFirst)) {
        if (claimed.length >= limit) break
        delivery.nextAttemptAt = leaseUntil
        claimed.push(copy(delivery))
      }
      return claimed
    },
    async save(delivery) {
      deliveries.set(delivery.id, copy(delivery))
    },
    async get(id) {
      const delivery = deliveries.get(id)
      return delivery ? copy(delivery) : undefined
    },
    async list(listOptions) {
      return [...deliveries.values()]
        .filter((one) => matches(one, listOptions))
        .sort(oldestFirst)
        .reverse()
        .slice(0, listOptions.limit)
        .map(copy)
    },
    async prune(before) {
      let removed = 0
      for (const delivery of [...deliveries.values()])
        if (finished(delivery, before)) {
          deliveries.delete(delivery.id)
          removed++
        }
      return removed
    },
  }
}

const FIELDS = [
  'endpoint',
  'event',
  'documentId',
  'documentType',
  'body',
  'status',
  'attempts',
  'nextAttemptAt',
  'lastAttemptAt',
  'lastStatus',
  'lastError',
  'deliveredAt',
] as const

function fromDocument(doc: StoredDocument): Delivery | undefined {
  if (doc._type !== DELIVERY_TYPE) return undefined
  const delivery: Record<string, unknown> = { id: doc._id, createdAt: doc._createdAt }
  for (const field of FIELDS)
    if (doc[field] !== undefined && doc[field] !== null) delivery[field] = doc[field]
  return delivery as unknown as Delivery
}

function toDocument(delivery: Delivery, updatedAt: string): StoredDocument {
  const doc: StoredDocument = {
    _id: delivery.id,
    _type: DELIVERY_TYPE,
    _rev: '',
    _createdAt: delivery.createdAt,
    _updatedAt: updatedAt,
    _updatedBy: 'system:webhooks',
  }
  for (const field of FIELDS) if (delivery[field] !== undefined) doc[field] = delivery[field]
  return doc
}

const WRITE = { actor: 'system:webhooks', operation: 'webhooks.deliver', history: false }

/**
 * An outbox in the site's document store, as `webhooks.delivery` documents
 * in the published copy. It uses the config's own `store`, which the plugin
 * hands it at startup; pass a store only to keep deliveries elsewhere. It
 * writes to the store directly, so these writes appear in no history and
 * fire no hooks. Every claim and every pending check lists the type, so keep
 * `keepDays` short on a busy site.
 */
export function storeOutbox(store?: DocumentStore): WebhookOutbox {
  const read = { perspective: 'published' as const }
  let bound = store
  const target = (): DocumentStore => {
    if (bound) return bound
    throw new VandraError(
      'internal',
      'storeOutbox() has no store yet. List the webhooks plugin in vandra.config, which hands it the store at startup.',
    )
  }

  async function all(): Promise<Array<{ delivery: Delivery; rev: string }>> {
    const found: Array<{ delivery: Delivery; rev: string }> = []
    for await (const doc of target().list(DELIVERY_TYPE, read)) {
      const delivery = fromDocument(doc)
      if (delivery) found.push({ delivery, rev: doc._rev })
    }
    return found
  }

  async function put(delivery: Delivery, ifRev?: string): Promise<boolean> {
    const doc = toDocument(delivery, delivery.lastAttemptAt ?? delivery.createdAt)
    const result = await target().write(
      [{ op: 'replace', doc, perspective: 'published', ...(ifRev ? { ifRev } : {}) }],
      WRITE,
    )
    if (result.ok) return true
    if (
      result.results.at(-1)?.ok === false &&
      (result.results.at(-1) as { code: string }).code === 'conflict'
    )
      return false
    throw new Error(`The webhook delivery "${delivery.id}" could not be saved.`)
  }

  return {
    kind: 'store',
    bind(core) {
      bound ??= core.store
    },
    async add(list) {
      if (list.length === 0) return
      const result = await target().write(
        list.map((delivery) => ({
          op: 'create' as const,
          doc: toDocument(delivery, delivery.createdAt),
          perspective: 'published' as const,
        })),
        WRITE,
      )
      if (!result.ok) throw new Error('The webhook deliveries could not be stored.')
    },
    async claim(now, leaseUntil, limit) {
      const candidates = (await all())
        .filter(({ delivery }) => due(delivery, now))
        .sort((a, b) => oldestFirst(a.delivery, b.delivery))
      const claimed: Delivery[] = []
      for (const { delivery, rev } of candidates) {
        if (claimed.length >= limit) break
        const next = { ...delivery, nextAttemptAt: leaseUntil }
        // A conflict means another process claimed it first.
        if (await put(next, rev)) claimed.push(next)
      }
      return claimed
    },
    async save(delivery) {
      await put(delivery)
    },
    async get(id) {
      const [doc] = await target().get([id], read)
      return doc ? fromDocument(doc) : undefined
    },
    async list(options) {
      return (await all())
        .map(({ delivery }) => delivery)
        .filter((one) => matches(one, options))
        .sort(oldestFirst)
        .reverse()
        .slice(0, options.limit)
    },
    async prune(before) {
      const old = (await all()).filter(({ delivery }) => finished(delivery, before))
      if (old.length === 0) return 0
      let removed = 0
      // One at a time, so a store without transactions removes what it can.
      for (const { delivery, rev } of old) {
        const result = await target().write(
          [{ op: 'delete', id: delivery.id, perspective: 'published', ifRev: rev }],
          WRITE,
        )
        if (result.ok) removed++
      }
      return removed
    },
  }
}
