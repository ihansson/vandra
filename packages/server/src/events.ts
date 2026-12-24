/**
 * The change feed (spec section 09, "Live preview"): `GET /v1/events` holds a
 * server-sent event stream open and sends `change` with the ids of documents
 * that changed, so a preview page in its own tab can update itself as the
 * Studio saves. A preview pane inside the Studio hears from the Studio and
 * needs none of this.
 *
 * Only ids the caller could read reach it. Each batch is run through
 * `documents.query` as the caller, so roles, a preview token's one draft and
 * hidden types all apply. A document that was deleted can no longer be read,
 * so its id is not sent; the page learns of it at its next change or reload.
 */
import { type Actor, type Core, isVandraError } from '@vandracms/core'
import { HttpError } from './respond.js'

export const EVENTS_PATH = '/v1/events'
/** How long changes are gathered before they are sent, in milliseconds. */
const BATCH_MS = 100
/** A comment line this often keeps proxies from closing a quiet stream. */
const HEARTBEAT_MS = 25_000

/** How many streams one actor may hold open at once, and how many a server holds in all. */
export const MAX_STREAMS_PER_ACTOR = 30
export const MAX_STREAMS = 1000

export interface ChangeFeedOptions {
  core: Core
  actor: Actor
  signal?: AbortSignal
  /** Overrides `MAX_STREAMS_PER_ACTOR` and `MAX_STREAMS`. */
  limits?: { perActor?: number; total?: number }
}

/** The open streams of each core, counted by actor. Every stream runs a query per batch of changes. */
const open = new WeakMap<Core, Map<string, number>>()

/** The ids among `ids` that `actor` can read, in the draft perspective when it may read drafts. */
async function readable(core: Core, actor: Actor, ids: string[], draft: boolean): Promise<string[]> {
  const from = Object.keys(core.schema.types)
  const result = await core.call(
    'documents.query',
    {
      from,
      where: { _id: { in: ids } },
      select: Object.fromEntries(from.map((type) => [type, { _id: true }])),
      perspective: draft ? 'draft' : 'published',
      limit: ids.length,
    },
    { actor },
  )
  return (result.items as Array<{ _id: string }>).map((item) => item._id)
}

/** Whether the actor may read drafts, learned by trying once. */
async function readsDrafts(core: Core, actor: Actor): Promise<boolean> {
  if (!core.capabilities.drafts) return false
  try {
    await readable(core, actor, ['vandra.events.probe'], true)
    return true
  } catch (error) {
    if (isVandraError(error) && (error.code === 'forbidden' || error.code === 'unauthenticated')) return false
    throw error
  }
}

/** The response that streams changes until the client goes away. */
export async function changeFeed({ core, actor, signal, limits }: ChangeFeedOptions): Promise<Response> {
  const draft = await readsDrafts(core, actor)
  // Fails with `forbidden` for a caller who may not query at all, before the stream starts.
  await readable(core, actor, ['vandra.events.probe'], draft)

  const counts = open.get(core) ?? new Map<string, number>()
  open.set(core, counts)
  let total = 0
  for (const count of counts.values()) total += count
  const mine = counts.get(actor.id) ?? 0
  if (mine >= (limits?.perActor ?? MAX_STREAMS_PER_ACTOR) || total >= (limits?.total ?? MAX_STREAMS))
    throw new HttpError(429, 'forbidden', 'Too many change feeds are open. Close one and try again.', {
      headers: { 'Retry-After': '5' },
    })
  counts.set(actor.id, mine + 1)
  const release = () => {
    const left = (counts.get(actor.id) ?? 1) - 1
    if (left > 0) counts.set(actor.id, left)
    else counts.delete(actor.id)
  }

  const encoder = new TextEncoder()
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let pending = new Set<string>()
      let timer: ReturnType<typeof setTimeout> | undefined
      let closed = false
      const send = (text: string) => {
        if (!closed) controller.enqueue(encoder.encode(text))
      }
      const flush = async () => {
        timer = undefined
        const ids = [...pending]
        pending = new Set()
        try {
          const seen = await readable(core, actor, ids, draft)
          if (seen.length) send(`event: change\ndata: ${JSON.stringify({ ids: seen })}\n\n`)
        } catch {
          // A failed check sends nothing. The next change tries again.
        }
      }
      const unsubscribe = core.changes((ids, change) => {
        // Something kept about a document, such as a comment, is for those who read drafts.
        if (change?.about && !draft) return
        for (const id of ids) pending.add(id)
        timer ??= setTimeout(() => void flush(), BATCH_MS)
      })
      const heartbeat = setInterval(() => send(': keep-alive\n\n'), HEARTBEAT_MS)
      // On Node, the heartbeat alone does not keep the process running.
      ;(heartbeat as unknown as { unref?(): void }).unref?.()
      stop = () => {
        if (closed) return
        closed = true
        release()
        unsubscribe()
        clearInterval(heartbeat)
        clearTimeout(timer)
        try {
          controller.close()
        } catch {}
      }
      signal?.addEventListener('abort', stop, { once: true })
      // Clients wait this long before reconnecting after the stream drops.
      send(`retry: 2000\nevent: ready\ndata: ${JSON.stringify({ drafts: draft })}\n\n`)
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Vary: 'Authorization, Cookie',
    },
  })
}
