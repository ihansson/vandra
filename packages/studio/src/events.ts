/**
 * The server's change feed, `GET /v1/events` (spec section 09), as the
 * Studio hears it: one stream per adapter, shared by every list and editor
 * that watches, open while anyone does.
 *
 * It is read with `fetch` rather than the browser's own event source, so it carries the same
 * token, headers and credentials as every other call of the adapter.
 *
 * When the stream drops it is opened again, sooner when the window gets
 * focus or the network comes back. Changes made while it was down were not
 * heard, so a stream that opens again reports one change of unknown ids, and
 * whoever watches reads again. While it is down, coming back to the window
 * reports the same, as the Studio did before it had a feed. A server without
 * the feed (an older one answers 404) is not asked again.
 */
import type { StudioChange } from './adapter.js'

export interface ChangeFeedOptions {
  /** The address of the feed. */
  url: string
  /** The `fetch` to use, with whatever the adapter sends on every request. */
  open(url: string, init: RequestInit): Promise<Response>
  /** Initial wait before opening again, in milliseconds, until the server says otherwise. */
  retryMs?: number
  /** The longest wait between attempts, in milliseconds. */
  maxRetryMs?: number
}

const RETRY_MS = 2000
const MAX_RETRY_MS = 30_000

/** Statuses that mean this server has no feed to offer, so asking again is pointless. */
const GONE = new Set([404, 405, 501])

export class ChangeFeed {
  private readonly listeners = new Set<(change: StudioChange) => void>()
  private controller: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private connected = false
  /** The stream was open before, so opening it again may have missed changes. */
  private opened = false
  private failures = 0
  private retryMs: number
  private gone = false
  /** Refused: open again only when the window is used or someone watches anew. */
  private waiting = false

  constructor(private readonly options: ChangeFeedOptions) {
    this.retryMs = options.retryMs ?? RETRY_MS
  }

  /** Whether the stream is open now. */
  get live(): boolean {
    return this.connected
  }

  /** Hear about changes. Returns the function that stops. */
  watch(listener: (change: StudioChange) => void): () => void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.start()
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return
      this.stop()
    }
  }

  private tell(change: StudioChange): void {
    for (const listener of [...this.listeners])
      try {
        listener(change)
      } catch (error) {
        console.error('A change listener failed', error)
      }
  }

  private readonly onWake = () => {
    if (this.connected) return
    // Whatever changed while the stream was down is unknown: look again.
    this.tell({})
    if (!this.gone) {
      clearTimeout(this.timer)
      this.timer = undefined
      void this.connect()
    }
  }

  private start(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.onWake)
      window.addEventListener('online', this.onWake)
    }
    if (!this.gone) void this.connect()
  }

  private stop(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.onWake)
      window.removeEventListener('online', this.onWake)
    }
    clearTimeout(this.timer)
    this.timer = undefined
    this.controller?.abort()
    this.controller = undefined
    this.connected = false
    this.opened = false
  }

  private schedule(): void {
    if (this.listeners.size === 0 || this.gone || this.waiting || this.timer) return
    const wait = Math.min(
      this.retryMs * 2 ** Math.min(this.failures, 4),
      this.options.maxRetryMs ?? MAX_RETRY_MS,
    )
    this.failures++
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.connect()
    }, wait)
  }

  private async connect(): Promise<void> {
    if (this.controller || this.listeners.size === 0) return
    this.waiting = false
    const controller = new AbortController()
    this.controller = controller
    try {
      const response = await this.options.open(this.options.url, {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        if (GONE.has(response.status)) this.gone = true
        // Nobody signed in, or not allowed to read: try again when the window is used, not on a timer.
        if (response.status === 401 || response.status === 403) this.waiting = true
        return
      }
      await this.read(response.body, controller.signal)
    } catch {
      // A network failure or an abort. Either way the stream is closed.
    } finally {
      if (this.controller === controller) this.controller = undefined
      this.connected = false
      if (!controller.signal.aborted) this.schedule()
    }
  }

  private async read(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const abort = () => void reader.cancel().catch(() => {})
    signal.addEventListener('abort', abort, { once: true })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n')
        let end = buffer.indexOf('\n\n')
        while (end !== -1) {
          this.dispatch(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
          end = buffer.indexOf('\n\n')
        }
      }
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  /** One event of the stream, as its lines. */
  private dispatch(block: string): void {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
      else if (field === 'retry' && /^\d+$/.test(value)) this.retryMs = Number(value)
    }
    if (event === 'ready') {
      this.connected = true
      this.failures = 0
      if (this.opened) this.tell({})
      this.opened = true
      return
    }
    if (event !== 'change') return
    try {
      const parsed = JSON.parse(data.join('\n')) as { ids?: unknown }
      const ids = Array.isArray(parsed.ids)
        ? parsed.ids.filter((id): id is string => typeof id === 'string')
        : []
      if (ids.length) this.tell({ ids })
    } catch {
      // Not a change this Studio understands.
    }
  }
}
