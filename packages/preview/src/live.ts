/**
 * `enablePreview` (spec section 09, "Live preview"): one call on a preview
 * page that keeps it up to date as the Studio saves, without reloading it,
 * and turns on click to edit.
 *
 * Where the news comes from:
 * - Inside the Studio's preview pane, or in a tab the pane opened, the
 *   Studio tells the page after each save, by `postMessage`.
 * - Anywhere else, with `server` set, the page listens to the server's
 *   change feed, `GET /v1/events`.
 *
 * What it does with it is `refresh`: by default the page is fetched again
 * and morphed in place. A framework adapter passes its own, such as
 * `router.refresh()` in Next.js.
 */
import type { StegaSource } from '@vandracms/core/stega'
import { morphPage } from './morph.js'
import { createOverlay } from './overlay.js'
import { editRoute, isStudioMessage, type PageMessage, PROTOCOL, type StudioMessage } from './protocol.js'

/** What changed, as far as the page was told. */
export interface PreviewChange {
  /** The ids of the documents that changed. */
  ids: string[]
}

export interface EnablePreviewOptions {
  /**
   * Bring the page up to date. Defaults to fetching the page again and
   * morphing the document to match (`morphPage`). Calls never overlap: a
   * change that arrives during one waits for it, and several waiting changes
   * make one call.
   */
  refresh?: (change: PreviewChange) => void | Promise<void>
  /**
   * The Vandra server, such as `http://localhost:4321`, for pages not opened
   * from the Studio: the page then listens to its change feed. The page's
   * origin must be the server's `preview.origin` or one of its `origins`.
   */
  server?: string
  /**
   * The Studio, for opening a field from a page not opened from the Studio.
   * Defaults to `<server>/studio/`.
   */
  studio?: string
  /** A preview token for the change feed. Defaults to the `vandra-preview` parameter of the page's URL. */
  token?: string
  /** Click to edit. On by default; it only shows on a page whose text carries source markers. */
  overlay?: boolean
  /** How long to wait for the Studio to answer before using the change feed, in milliseconds. */
  handshakeMs?: number
  /**
   * How long to wait after hearing of a change before refreshing, in
   * milliseconds. Defaults to 120. A site that reads content files in its
   * own process (local files, mode A) learns of a change from a file
   * watcher, a moment after the Studio's save; refreshing at once could
   * render the old content. A site that reads over HTTP can pass 0.
   */
  settleMs?: number
  /** Told when a refresh fails. Defaults to `console.error`. */
  onError?: (error: unknown) => void
}

export type DisablePreview = () => void

const PREVIEW_PARAM = 'vandra-preview'

/** The window of the Studio that framed or opened this page, if any. */
function studioWindow(): Window | undefined {
  if (window.parent !== window) return window.parent
  if (window.opener && window.opener !== window) return window.opener as Window
  return undefined
}

type Outgoing = PageMessage extends infer M
  ? M extends PageMessage
    ? Omit<M, 'vandra' | 'from'>
    : never
  : never

function send(target: Window | undefined, message: Outgoing): void {
  target?.postMessage({ vandra: PROTOCOL, from: 'page', ...message }, '*')
}

/** Calls `run` for changes one at a time, folding changes that arrive meanwhile into the next call. */
function serial(
  run: (change: PreviewChange) => void | Promise<void>,
  onError: (error: unknown) => void,
  after: () => void,
  settleMs: number,
) {
  let running = false
  let waiting: Set<string> | undefined
  async function loop(ids: Set<string>) {
    running = true
    if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs))
    try {
      await run({ ids: [...ids] })
    } catch (error) {
      onError(error)
    }
    after()
    const next = waiting
    waiting = undefined
    if (next) await loop(next)
    else running = false
  }
  return (ids: string[]) => {
    if (running) {
      waiting ??= new Set()
      for (const id of ids) waiting.add(id)
      return
    }
    void loop(new Set(ids))
  }
}

export function enablePreview(options: EnablePreviewOptions = {}): DisablePreview {
  if (typeof window === 'undefined') return () => {}
  const onError = options.onError ?? ((error: unknown) => console.error('Vandra preview:', error))
  const studio = studioWindow()
  const refresh = options.refresh ?? (() => morphPage())
  const cleanups: Array<() => void> = []
  let fromStudio = false

  const changed = serial(
    refresh,
    onError,
    () => {
      if (fromStudio) send(studio, { kind: 'ready', url: location.href })
    },
    options.settleMs ?? 120,
  )

  // Click to edit: through the Studio that holds this page, else in a Studio tab.
  const studioUrl =
    options.studio ?? (options.server ? `${options.server.replace(/\/+$/, '')}/studio/` : undefined)
  const openField = (source: StegaSource) => {
    if (fromStudio) send(studio, { kind: 'edit', source })
    else if (studioUrl) window.open(`${studioUrl}#${editRoute(source)}`, 'vandra-studio')
  }
  if (options.overlay !== false) {
    const overlay = createOverlay({ onEdit: openField })
    cleanups.push(() => overlay.destroy())
  }

  // The change feed, for a page the Studio does not answer for.
  let source: EventSource | undefined
  function listenToServer() {
    if (!options.server || source || typeof EventSource === 'undefined') return
    const url = new URL('/v1/events', options.server)
    const token = options.token ?? new URLSearchParams(location.search).get(PREVIEW_PARAM)
    if (token) url.searchParams.set(PREVIEW_PARAM, token)
    source = new EventSource(url, { withCredentials: true })
    source.addEventListener('change', (event) => {
      try {
        const { ids } = JSON.parse((event as MessageEvent<string>).data) as { ids: string[] }
        changed(ids)
      } catch (error) {
        onError(error)
      }
    })
  }
  cleanups.push(() => source?.close())

  if (studio) {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== studio || !isStudioMessage(event.data)) return
      const message = event.data as StudioMessage
      if (message.kind === 'hello') {
        fromStudio = true
        clearTimeout(timer)
        source?.close()
        source = undefined
      } else if (message.kind === 'changed' && fromStudio) changed(message.ids)
    }
    window.addEventListener('message', onMessage)
    cleanups.push(() => window.removeEventListener('message', onMessage))
    // A client-side router moves without a load: tell the pane's address line.
    let shown = location.href
    const moved = () => {
      if (!fromStudio || location.href === shown) return
      shown = location.href
      send(studio, { kind: 'location', url: shown })
    }
    const navigation = (window as { navigation?: EventTarget }).navigation
    if (navigation) {
      navigation.addEventListener('navigatesuccess', moved)
      cleanups.push(() => navigation.removeEventListener('navigatesuccess', moved))
    }
    window.addEventListener('popstate', moved)
    window.addEventListener('hashchange', moved)
    cleanups.push(() => {
      window.removeEventListener('popstate', moved)
      window.removeEventListener('hashchange', moved)
    })
    send(studio, { kind: 'ready', url: location.href })
    const timer = setTimeout(listenToServer, options.handshakeMs ?? 1500)
    cleanups.push(() => clearTimeout(timer))
  } else listenToServer()

  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  }
}
