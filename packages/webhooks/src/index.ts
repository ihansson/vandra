/**
 * `@vandracms/webhooks`: signed HTTP callbacks on document events (spec
 * sections 08 and 09). Built on core's `committed` hook, which hands over
 * each changed document with its copies before and after, once the store has
 * the write.
 *
 * ```ts
 * // vandra.config.ts
 * plugins: [
 *   webhooks({
 *     endpoints: [
 *       { name: 'rebuild', url: process.env.DEPLOY_HOOK_URL!, secret: false, publishedOnly: true },
 *       { name: 'search', url: 'https://search.example.com/vandra', secret: process.env.WEBHOOK_SECRET! },
 *     ],
 *   }),
 * ]
 * ```
 */
import {
  type CommittedEvent,
  type DocumentEventType,
  defineOperation,
  definePlugin,
  type HookCall,
  type ServerPlugin,
  s,
  VandraError,
} from '@vandracms/core'
import { type Delivery, memoryOutbox, type WebhookOutbox } from './outbox.js'
import { DELIVERY_STATUSES, DELIVERY_TYPE, PLUGIN_NAME, PREFIX, SCHEMA_IMPORT } from './schema.js'
import { secretBytes, signatureHeaders } from './signature.js'

export type { Delivery, ListOptions, MemoryOutboxOptions, WebhookOutbox } from './outbox.js'
export { memoryOutbox, storeOutbox } from './outbox.js'
export { DELIVERY_TYPE, type DeliveryStatus } from './schema.js'
export {
  generateSecret,
  HEADER_ID,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  type VerifiedWebhook,
  type VerifyOptions,
  verifyWebhook,
  WebhookVerificationError,
} from './signature.js'

export const EVENT_TYPES: readonly DocumentEventType[] = [
  'document.created',
  'document.updated',
  'document.published',
  'document.unpublished',
  'document.deleted',
]

/** The permission every operation of the plugin needs. */
export const MANAGE_WEBHOOKS = 'webhooks.manage'

/** Seconds to wait before each retry: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h. Eight attempts over about 28 hours. */
export const DEFAULT_RETRY_DELAYS: readonly number[] = [5, 300, 1800, 7200, 18_000, 36_000, 36_000]

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const MAX_ERROR = 500

export interface EndpointOptions {
  /** Lowercase letters, digits and `-`. Names the endpoint in the delivery log. */
  name: string
  /** `https://`, or `http://` to localhost. */
  url: string
  /**
   * The signing secret, or a list while rotating it: the request is signed
   * with each. `false` sends it unsigned, for a URL that is its own secret,
   * such as a Netlify or Vercel deploy hook.
   */
  secret: string | readonly string[] | false
  /** The events to send. Default: all five. */
  events?: readonly DocumentEventType[]
  /**
   * The document types to send. Default: every type of the site's own, which
   * leaves out the types of plugins and core (any name with a dot, such as
   * `vandra.asset`). List one here to include it.
   */
  types?: readonly string[]
  /**
   * Send only changes to what the public sees: the published copy was
   * created, changed or removed. Draft saves are left out. On a store
   * without drafts every write is published, so this changes nothing there.
   * Right for rebuilding a static site.
   */
  publishedOnly?: boolean
  /**
   * `full` sends the document's copies before and after the change. `summary`
   * sends the event alone: id, type, revision, operation, actor and time.
   * Default `full`. Drafts are in a `full` body, so send it only to receivers
   * trusted with unpublished content.
   */
  include?: 'full' | 'summary'
  /** Extra request headers, such as an API key the receiver wants. */
  headers?: Record<string, string>
  /** A last say on each event, after the other filters. */
  filter?: (event: CommittedEvent) => boolean
  /**
   * Send one request for each operation, listing every change it made, in
   * place of one request for each changed document. The body's `type` is
   * `documents.changed` and its `data.changes` holds the events. Default: on
   * for an unsigned endpoint (`secret: false`), so publishing twenty
   * documents starts one rebuild, and off for a signed one.
   */
  batch?: boolean
}

export interface WebhooksOptions {
  endpoints: readonly EndpointOptions[]
  /**
   * Where deliveries wait until they are delivered. Default `memoryOutbox()`,
   * which a restart empties. On serverless hosts use `storeOutbox()`, which
   * keeps them in the config's store, and call `webhooks.deliver` on a schedule.
   */
  outbox?: WebhookOutbox
  /**
   * `inline` (default) sends while the write's operation waits, so the
   * request is made before the caller hears back, which serverless hosts
   * need. `background` returns once the delivery is in the outbox and sends
   * after. On a serverless host that needs the server's `waitUntil`, which
   * keeps the function alive until the request is made.
   */
  delivery?: 'inline' | 'background'
  /** How long to wait for a receiver, in milliseconds. Default 5000. */
  timeout?: number
  /** Seconds before each retry. The number of attempts is one more than its length. */
  retryDelays?: readonly number[]
  /**
   * Retry with a timer in this process when an attempt fails. Default `true`.
   * A timer does not outlive a serverless function: there, schedule
   * `webhooks.deliver` as well.
   */
  retryTimer?: boolean
  /** Days to keep delivered and failed deliveries in the log. Default 7. */
  keepDays?: number
  /** For tests. */
  fetch?: typeof fetch
  /** The clock in milliseconds, for tests. */
  now?: () => number
  /** Where failed attempts are reported. Default: nowhere, the log keeps them. */
  onError?: (error: unknown, delivery: Delivery) => void
}

interface Endpoint {
  name: string
  url: string
  secret: readonly string[] | false
  events: ReadonlySet<string>
  types: ReadonlySet<string> | undefined
  publishedOnly: boolean
  include: 'full' | 'summary'
  headers: Record<string, string>
  filter: ((event: CommittedEvent) => boolean) | undefined
  batch: boolean
}

/** The `type` of a request that lists every change of one operation. */
export const BATCH_EVENT = 'documents.changed'

function invalid(message: string): never {
  throw new VandraError('invalid_schema', `Plugin "${PLUGIN_NAME}": ${message}`)
}

function checkEndpoint(options: EndpointOptions, seen: Set<string>): Endpoint {
  const { name } = options
  if (typeof name !== 'string' || !NAME_PATTERN.test(name))
    invalid(`the endpoint name "${String(name)}" must be lowercase letters, digits and "-".`)
  if (seen.has(name)) invalid(`the endpoint "${name}" is listed twice.`)
  seen.add(name)
  const what = `the endpoint "${name}"`

  let url: URL
  try {
    url = new URL(options.url)
  } catch {
    invalid(`${what} needs a "url", and "${String(options.url)}" is not one.`)
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    invalid(`${what} must use https, or http to localhost.`)
  if (url.username || url.password) invalid(`${what} must not hold a user name or password in its url.`)

  let secret: readonly string[] | false
  if (options.secret === false) secret = false
  else {
    const list = typeof options.secret === 'string' ? [options.secret] : [...(options.secret ?? [])]
    if (list.length === 0)
      invalid(
        `${what} needs a "secret" to sign with, read from the environment, or "secret: false" for a url that is its own secret.`,
      )
    for (const one of list)
      try {
        secretBytes(one)
      } catch (error) {
        invalid(`${what}: ${(error as Error).message}`)
      }
    secret = Object.freeze(list)
  }

  const events = options.events ?? EVENT_TYPES
  for (const event of events)
    if (!EVENT_TYPES.includes(event))
      invalid(`${what} lists the event "${event}", which is not one of ${EVENT_TYPES.join(', ')}.`)
  if (options.include !== undefined && options.include !== 'full' && options.include !== 'summary')
    invalid(`${what} has "include: ${String(options.include)}". Use "full" or "summary".`)
  if (options.filter !== undefined && typeof options.filter !== 'function')
    invalid(`${what} has a "filter" that is not a function.`)
  if (options.batch !== undefined && typeof options.batch !== 'boolean')
    invalid(`${what} has a "batch" that is not true or false.`)
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    const lower = key.toLowerCase()
    if (lower.startsWith('webhook-') || lower === 'content-type')
      invalid(`${what} cannot set the "${key}" header, which the plugin sets.`)
    headers[key] = String(value)
  }

  return {
    name,
    url: url.href,
    secret,
    events: new Set(events),
    types: options.types ? new Set(options.types) : undefined,
    publishedOnly: options.publishedOnly ?? false,
    include: options.include ?? 'full',
    headers,
    filter: options.filter,
    batch: options.batch ?? secret === false,
  }
}

/** Whether a change touched the published copy: it appeared, changed or went away. */
export function changesPublished(event: Pick<CommittedEvent, 'before' | 'after'>): boolean {
  return (event.before.published?._rev ?? null) !== (event.after.published?._rev ?? null)
}

function wants(endpoint: Endpoint, event: CommittedEvent): boolean {
  if (!endpoint.events.has(event.type)) return false
  if (endpoint.types ? !endpoint.types.has(event.documentType) : event.documentType.includes('.'))
    return false
  if (endpoint.publishedOnly && !changesPublished(event)) return false
  return endpoint.filter ? endpoint.filter(event) === true : true
}

/** What a body says about one event: all of it, or all but the document's copies. */
function dataOf(endpoint: Endpoint, event: CommittedEvent) {
  const { before, after, ...summary } = event
  return endpoint.include === 'full' ? { ...summary, before, after } : summary
}

/** The body, in the Standard Webhooks shape: `{ type, timestamp, data }`. */
function body(endpoint: Endpoint, event: CommittedEvent): string {
  return JSON.stringify({ type: event.type, timestamp: event.time, data: dataOf(endpoint, event) })
}

/** The body of a request that lists every change of one operation, in the same shape. */
function batchBody(endpoint: Endpoint, events: readonly CommittedEvent[], call: HookCall): string {
  return JSON.stringify({
    type: BATCH_EVENT,
    timestamp: events.at(-1)!.time,
    data: {
      operation: call.operation,
      actor: call.actor.id,
      changes: events.map((event) => dataOf(endpoint, event)),
    },
  })
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let id = 'whd-'
  for (const byte of bytes) id += ID_ALPHABET[byte % 32]
  return id
}

function message(error: unknown): string {
  const text =
    error instanceof Error
      ? error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'The receiver did not answer in time.'
        : error.message
      : String(error)
  return text.slice(0, MAX_ERROR)
}

/**
 * The webhooks plugin. Every change that an endpoint wants becomes one
 * delivery per endpoint, written to the outbox before the write's operation
 * returns, then sent, signed, and retried until the receiver answers with a
 * 2xx status or the retries run out.
 */
export function webhooks(options: WebhooksOptions): ServerPlugin {
  if (!options || !Array.isArray(options.endpoints))
    invalid('"endpoints" must be a list. An empty list sends nothing.')
  const seen = new Set<string>()
  const endpoints = new Map(options.endpoints.map((one) => [one.name, checkEndpoint(one, seen)]))
  const outbox = options.outbox ?? memoryOutbox()
  const mode = options.delivery ?? 'inline'
  if (mode !== 'inline' && mode !== 'background')
    invalid(`"delivery: ${String(mode)}". Use "inline" or "background".`)
  const timeout = options.timeout ?? 5000
  const retryDelays = [...(options.retryDelays ?? DEFAULT_RETRY_DELAYS)]
  if (!Number.isFinite(timeout) || timeout <= 0) invalid('"timeout" must be a number of milliseconds.')
  for (const delay of retryDelays)
    if (!Number.isFinite(delay) || delay < 0) invalid('"retryDelays" must be seconds, none negative.')
  const keepDays = options.keepDays ?? 7
  if (!Number.isFinite(keepDays) || keepDays < 0) invalid('"keepDays" must be a number of days.')
  const retryTimer = options.retryTimer ?? true
  const send = options.fetch ?? ((input, init) => fetch(input, init))
  const clock = options.now ?? Date.now
  const iso = (ms: number) => new Date(ms).toISOString()
  // A claim lasts as long as an attempt can, and some.
  const lease = () => iso(clock() + timeout + 30_000)

  let timer: ReturnType<typeof setTimeout> | undefined
  let timerAt = Number.POSITIVE_INFINITY

  function schedule(at: number) {
    if (!retryTimer || at >= timerAt) return
    if (timer) clearTimeout(timer)
    timerAt = at
    timer = setTimeout(
      () => {
        timer = undefined
        timerAt = Number.POSITIVE_INFINITY
        deliverDue(50).catch(() => {})
      },
      Math.max(0, at - clock()),
    )
    ;(timer as { unref?: () => void }).unref?.()
  }

  /** One attempt. Saves the outcome and returns the delivery as it now is. */
  async function attempt(delivery: Delivery): Promise<Delivery> {
    const endpoint = endpoints.get(delivery.endpoint)
    const started = clock()
    const next: Delivery = { ...delivery, attempts: delivery.attempts + 1, lastAttemptAt: iso(started) }
    delete next.lastStatus
    delete next.lastError
    let failure: string | undefined
    if (!endpoint) failure = `The endpoint "${delivery.endpoint}" is no longer in the config.`
    else
      try {
        const headers: Record<string, string> = {
          ...endpoint.headers,
          'content-type': 'application/json',
          'user-agent': 'vandra-webhooks',
          ...(endpoint.secret
            ? await signatureHeaders(endpoint.secret, delivery.id, delivery.body, started)
            : { 'webhook-id': delivery.id }),
        }
        const response = await send(endpoint.url, {
          method: 'POST',
          headers,
          body: delivery.body,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeout),
        })
        next.lastStatus = response.status
        // The body is not needed; release the connection.
        await response.body?.cancel().catch(() => {})
        if (response.status < 200 || response.status >= 300)
          failure = `The receiver answered ${response.status}.`
      } catch (error) {
        failure = message(error)
      }

    if (failure === undefined) {
      next.status = 'delivered'
      next.deliveredAt = iso(clock())
      delete next.nextAttemptAt
    } else {
      next.lastError = failure
      const delay = endpoint ? retryDelays[next.attempts - 1] : undefined
      if (delay === undefined) {
        next.status = 'failed'
        delete next.nextAttemptAt
      } else {
        next.status = 'pending'
        const at = clock() + delay * 1000
        next.nextAttemptAt = iso(at)
        schedule(at)
      }
      options.onError?.(new Error(failure), next)
    }
    await outbox.save(next)
    return next
  }

  async function deliverDue(limit: number) {
    const claimed = await outbox.claim(iso(clock()), lease(), limit)
    const done = await Promise.all(claimed.map(attempt))
    const pruned = await outbox.prune(iso(clock() - keepDays * 86_400_000))
    const pending = await outbox.list({ status: 'pending', limit: 1 })
    return {
      attempted: done.length,
      delivered: done.filter((one) => one.status === 'delivered').length,
      failed: done.filter((one) => one.status === 'failed').length,
      retrying: done.filter((one) => one.status === 'pending').length,
      pruned,
      morePending: pending.length > 0,
    }
  }

  /** The changes of an operation still running that each batching endpoint wants, by the operation's call. */
  const gathering = new WeakMap<HookCall, Map<Endpoint, CommittedEvent[]>>()

  async function committed(
    event: CommittedEvent,
    call: HookCall,
    position?: { index: number; total: number },
  ) {
    const created = iso(clock())
    const deliveries: Delivery[] = []
    for (const endpoint of endpoints.values()) {
      if (!wants(endpoint, event)) continue
      if (endpoint.batch) {
        let gathered = gathering.get(call)
        if (!gathered) {
          gathered = new Map()
          gathering.set(call, gathered)
        }
        const wanted = gathered.get(endpoint)
        if (wanted) wanted.push(event)
        else gathered.set(endpoint, [event])
        continue
      }
      deliveries.push({
        id: newId(),
        endpoint: endpoint.name,
        event: event.type,
        documentId: event.id,
        documentType: event.documentType,
        body: body(endpoint, event),
        status: 'pending',
        attempts: 0,
        createdAt: created,
        // Claimed by this process from the start, so a scheduled run does not send it at the same moment.
        nextAttemptAt: lease(),
      })
    }
    // The operation's last change: one delivery for each endpoint that gathered any.
    if (!position || position.index === position.total - 1) {
      for (const [endpoint, events] of gathering.get(call) ?? []) {
        const first = events[0]!
        deliveries.push({
          id: newId(),
          endpoint: endpoint.name,
          event: BATCH_EVENT,
          // The log names the first document. The body lists them all.
          documentId: first.id,
          documentType: first.documentType,
          body: batchBody(endpoint, events, call),
          status: 'pending',
          attempts: 0,
          createdAt: created,
          nextAttemptAt: lease(),
        })
      }
      gathering.delete(call)
    }
    if (deliveries.length === 0) return
    // Durable first: once this returns, the caller's write is acknowledged.
    await outbox.add(deliveries)
    const sending = Promise.all(deliveries.map(attempt))
    if (mode === 'inline') await sending
    // The platform keeps the function alive until it is sent, where it can.
    else call.waitUntil(sending)
  }

  const deliveryInfo = s.object({
    id: s.string(),
    endpoint: s.string(),
    event: s.string(),
    documentId: s.string(),
    documentType: s.string(),
    status: s.enum(DELIVERY_STATUSES),
    attempts: s.number(),
    createdAt: s.string(),
    nextAttemptAt: s.string().optional(),
    lastAttemptAt: s.string().optional(),
    lastStatus: s.number().optional(),
    lastError: s.string().optional(),
    deliveredAt: s.string().optional(),
  })
  // The body can hold drafts, so the log shows everything else.
  const info = ({ body: _body, ...rest }: Delivery) => rest

  const deliver = defineOperation({
    name: 'webhooks.deliver',
    description:
      'Send the webhook deliveries that are due: retries, and any a stopped process left behind. Call it on a schedule, such as every five minutes, where the server does not keep running. Also clears old entries from the log.',
    input: s.object({ limit: s.number().int().min(1).max(500).optional() }),
    output: s.object({
      attempted: s.number(),
      delivered: s.number(),
      failed: s.number().describe('Given up on in this run, after the last retry.'),
      retrying: s.number(),
      pruned: s.number(),
      morePending: s.boolean().describe('Deliveries are still waiting, due now or later.'),
    }),
    permission: MANAGE_WEBHOOKS,
    mutates: true,
    idempotent: true,
    async run(_ctx, input) {
      return deliverDue(input.limit ?? 50)
    },
  })

  const list = defineOperation({
    name: 'webhooks.deliveries',
    description:
      'The webhook delivery log, newest first: which endpoint, which event and document, the status, attempts and the last error. Bodies are not shown.',
    input: s.object({
      status: s.enum(DELIVERY_STATUSES).optional(),
      endpoint: s.string().optional(),
      documentId: s.string().optional(),
      limit: s.number().int().min(1).max(500).optional(),
    }),
    output: s.object({ deliveries: s.array(deliveryInfo) }),
    permission: MANAGE_WEBHOOKS,
    mutates: false,
    idempotent: true,
    async run(_ctx, input) {
      const found = await outbox.list({
        limit: input.limit ?? 50,
        ...(input.status ? { status: input.status } : {}),
        ...(input.endpoint ? { endpoint: input.endpoint } : {}),
        ...(input.documentId ? { documentId: input.documentId } : {}),
      })
      return { deliveries: found.map(info) }
    },
  })

  const redeliver = defineOperation({
    name: 'webhooks.redeliver',
    description:
      'Send one webhook delivery again now, with the same id and body, such as one that failed while the receiver was down. Its retries start over if it fails.',
    input: s.object({ id: s.string().min(1).max(100) }),
    output: s.object({ delivery: deliveryInfo }),
    permission: MANAGE_WEBHOOKS,
    mutates: true,
    async run(_ctx, input) {
      const found = await outbox.get(input.id)
      if (!found) throw new VandraError('not_found', `There is no webhook delivery "${input.id}".`)
      if (!endpoints.has(found.endpoint))
        throw new VandraError('validation', `The endpoint "${found.endpoint}" is no longer in the config.`)
      // Sending twice is harmless: the receiver sees the same webhook-id.
      return { delivery: info(await attempt({ ...found, status: 'pending', attempts: 0 })) }
    },
  })

  const listEndpoints = defineOperation({
    name: 'webhooks.endpoints',
    description:
      'The configured webhook endpoints: name, host, events, types and whether requests are signed. Full urls and secrets are not shown.',
    input: s.object({}),
    output: s.object({
      endpoints: s.array(
        s.object({
          name: s.string(),
          host: s.string(),
          events: s.array(s.string()),
          types: s.array(s.string()).optional(),
          publishedOnly: s.boolean(),
          include: s.enum(['full', 'summary'] as const),
          signed: s.boolean(),
        }),
      ),
    }),
    permission: MANAGE_WEBHOOKS,
    mutates: false,
    idempotent: true,
    async run() {
      return {
        endpoints: [...endpoints.values()].map((one) => ({
          name: one.name,
          // A deploy hook's path is its secret.
          host: new URL(one.url).host,
          events: [...one.events],
          ...(one.types ? { types: [...one.types] } : {}),
          publishedOnly: one.publishedOnly,
          include: one.include,
          signed: one.secret !== false,
        })),
      }
    },
  })

  const self = `system:${PLUGIN_NAME}`
  return definePlugin({
    name: PLUGIN_NAME,
    prefix: PREFIX,
    ...(outbox.kind === 'store' ? { schema: { import: SCHEMA_IMPORT } } : {}),
    hooks: { committed },
    operations: [deliver, list, redeliver, listEndpoints],
    setup: ({ core }) => outbox.bind?.(core),
    access: {
      // Delivery documents are the plugin's alone, as the store outbox keeps them.
      read: (actor, type) => type !== DELIVERY_TYPE || actor.id === self,
      write: (actor, _operation, doc) => doc.type !== DELIVERY_TYPE || actor.id === self,
    },
  })
}
