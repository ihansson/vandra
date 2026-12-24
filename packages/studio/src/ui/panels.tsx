/**
 * Two panels beside a document: the preview of its draft on the project's own
 * site (spec section 09), and the documents that use it (spec section 08).
 */
import { type BuiltinOutput, PREVIEW_TOKEN_PREFIX, type StegaSource } from '@vandracms/core'
import { isPageMessage, type PageMessage, PROTOCOL, type StudioMessage } from '@vandracms/preview'
import {
  Banner,
  ButtonLink,
  EmptyState,
  IconButton,
  icons,
  ListRow,
  Select,
  StatusDot,
  TextInput,
} from '@vandracms/ui'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { toStudioError } from '../adapter.js'
import { findType, typeLabel } from '../model.js'
import { useT } from '../strings/index.js'
import { type Loaded, useLoad, useStudio } from './context.js'
import { docRoute } from './navigation.js'

/** `rev` is the revision the link was asked for, so the pane hears of each save. */
export type PreviewLink = { url: string; rev: string; expiresAt?: string } | { problem: string }

/**
 * The preview link for a document, asked again after every save so the page
 * shows what was just saved and the token never runs out while it is open.
 * `undefined` while unknown or when there is no preview for this document's
 * type at all, in which case the Studio shows no button.
 */
export function usePreviewLink(
  id: string | undefined,
  type: string,
  rev: string | undefined,
  wanted: boolean,
) {
  const { api, missing } = useStudio()
  const [link, setLink] = useState<PreviewLink>()
  const [asked, setAsked] = useState(false)
  const available = !missing.preview && !missing.previewTypes.has(type)
  // Asked once when the document opens, to know whether to offer it, then on every save while open.
  const key = wanted ? rev : asked ? undefined : rev
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the revision while the pane is open
  useEffect(() => {
    if (id === undefined || !available || key === undefined) return
    let current = true
    api['documents.preview']({ id }).then(
      (result) => {
        if (!current) return
        setAsked(true)
        setLink({ url: result.url, rev: key, ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}) })
      },
      (error) => {
        if (!current) return
        setAsked(true)
        const failed = toStudioError(error)
        if (failed.code === 'unsupported') {
          // No preview settings, or none for this type: there is nothing to offer.
          if (failed.details?.type !== undefined) missing.previewTypes.add(type)
          else missing.preview = true
          setLink(undefined)
        } else setLink({ problem: failed.message })
      },
    )
    return () => {
      current = false
    }
  }, [api, id, key, available])
  return available ? link : undefined
}

const WIDTHS = [
  { value: 'fill', label: 'preview.width.fill' },
  { value: '768', label: 'preview.width.tablet' },
  { value: '390', label: 'preview.width.phone' },
] as const

/** A preview link with its token taken out: two links with the same address show the same page. */
function pageOf(url: string): string {
  try {
    const parsed = new URL(url, 'http://relative.invalid')
    for (const name of [...parsed.searchParams.keys()])
      if (parsed.searchParams.get(name)?.startsWith(PREVIEW_TOKEN_PREFIX)) parsed.searchParams.delete(name)
    return parsed.href
  } catch {
    return url
  }
}

/** `claimed` as a whole address, if it is an http(s) address on `origin`. */
export function ownAddress(claimed: string, origin: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(claimed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  return parsed.origin === origin ? parsed.href : undefined
}

/**
 * `address` with the preview token of `link` on it, if it is on the same
 * site: a page reached by the address line or Back shows the draft too. A
 * token is never sent to another site.
 */
function withToken(address: string, link: string): string {
  const from = new URL(link, window.location.href)
  const to = new URL(address, from)
  if (to.origin !== from.origin) return to.href
  for (const [name, value] of from.searchParams)
    if (value.startsWith(PREVIEW_TOKEN_PREFIX)) to.searchParams.set(name, value)
  return to.href
}

/** What the address line shows: the path on the project's site, the whole address elsewhere. */
function shownAddress(address: string, link: string): string {
  try {
    const site = new URL(link, window.location.href)
    const page = new URL(pageOf(address), site)
    return page.origin === site.origin ? `${page.pathname}${page.search}${page.hash}` : page.href
  } catch {
    return address
  }
}

/** A token with less than this left is renewed by loading the page again. */
const RENEW_BEFORE_MS = 5 * 60 * 1000

function studioMessage(message: { kind: 'hello' } | { kind: 'changed'; ids: string[] }): StudioMessage {
  return { vandra: PROTOCOL, from: 'studio', ...message }
}

/**
 * The preview split: the project's own page in a frame, at the width of the
 * pane or of a tablet or phone, with a way to open it in a tab and to load
 * it again.
 *
 * A page that runs `@vandracms/preview` says so when it loads. From then on a
 * save does not load the frame again: the page is told which document
 * changed and updates itself in place, and a click on its text opens the
 * field here (`onEdit`). A page without it is loaded again after each save.
 * A tab opened with "Open in a new tab" is kept up to date the same way.
 *
 * The address line under the header moves around the site while click to
 * edit takes the page's own links (spec section 14). It shows where a
 * listening page is, which the page reports; Back and Reload load the frame
 * afresh at an address, with the preview token on it, rather than walking
 * the browser's history, which the frame shares with the Studio's routes.
 */
export function PreviewPane({
  link,
  documentId,
  onClose,
  onEdit,
}: {
  link: PreviewLink
  documentId: string
  onClose(): void
  onEdit?(source: StegaSource): void
}) {
  const [width, setWidth] = useState('fill')
  const t = useT()
  const [reloads, setReloads] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  // Pages that said they listen: the frame's and any tabs opened from here.
  const live = useRef(new Set<MessageEventSource>())
  const tabs = useRef(new Set<Window>())
  const url = 'url' in link ? link.url : undefined
  // The address the frame was loaded with, kept while saves only need a message.
  const [loaded, setLoaded] = useState(url)
  // An address the frame was sent to from the address line, Back or Reload.
  const [goTo, setGoTo] = useState<string>()
  // Where a listening page says it is, and where it has been since the frame loaded, for Back.
  const [trail, setTrail] = useState<string[]>([])
  const [address, setAddress] = useState<string>()
  const hintId = useId()
  const latest = useRef({ onEdit, documentId })
  latest.current = { onEdit, documentId }

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isPageMessage(event.data) || !event.source) return
      const fromFrame = event.source === frame.current?.contentWindow
      const fromTab = tabs.current.has(event.source as Window)
      if (!fromFrame && !fromTab) return
      const message = event.data as PageMessage
      if (message.kind === 'ready') {
        live.current.add(event.source)
        ;(event.source as Window).postMessage(studioMessage({ kind: 'hello' }), '*')
      } else if (message.kind === 'edit') latest.current.onEdit?.(message.source)
      if (
        fromFrame &&
        (message.kind === 'ready' || message.kind === 'location') &&
        typeof message.url === 'string'
      ) {
        // The page says where it is, and a page can say anything. Only a web
        // address on the origin the message came from is believed, so the
        // address line never shows one site while the frame holds another, and
        // Back and Reload never load anything but a web page.
        const at = ownAddress(message.url, event.origin)
        if (at === undefined) return
        setTrail((was) =>
          pageOf(was.at(-1) ?? '') === pageOf(at) ? [...was.slice(0, -1), at] : [...was, at],
        )
        setAddress(undefined)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // After a save: tell a listening page, else load the frame again.
  const rev = 'url' in link ? link.rev : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new revision is what this reacts to
  useEffect(() => {
    if (url === undefined) return
    const target = frame.current?.contentWindow
    const listening = target ? live.current.has(target) : false
    const expires = 'url' in link && link.expiresAt ? Date.parse(link.expiresAt) : undefined
    const renew = loaded !== undefined && expires !== undefined && expires - Date.now() < RENEW_BEFORE_MS
    for (const tab of tabs.current)
      if (tab.closed) tabs.current.delete(tab)
      else if (live.current.has(tab))
        tab.postMessage(studioMessage({ kind: 'changed', ids: [latest.current.documentId] }), '*')
    if (listening && loaded !== undefined && pageOf(loaded) === pageOf(url) && !renew) {
      target!.postMessage(studioMessage({ kind: 'changed', ids: [latest.current.documentId] }), '*')
      return
    }
    if (target) live.current.delete(target)
    // A new token for the same page keeps the frame where it is; a new page goes to it.
    const here = trail.at(-1)
    const stay = listening && goTo !== undefined && here !== undefined && pageOf(loaded ?? '') === pageOf(url)
    load(stay ? withToken(here, url) : undefined, stay ? trail : [])
    setLoaded(url)
  }, [rev, url])

  /** Loads the frame afresh at `to`, or at the document's page. */
  function load(to: string | undefined, keep: string[]) {
    const target = frame.current?.contentWindow
    if (target) live.current.delete(target)
    setGoTo(to)
    setTrail(keep)
    setAddress(undefined)
    setReloads((n) => n + 1)
  }
  const here = trail.at(-1)
  const back = () => {
    const previous = trail.at(-2)
    if (previous !== undefined && url !== undefined) load(withToken(previous, url), trail.slice(0, -1))
  }
  const reload = () => {
    if (url === undefined) return
    if (here !== undefined) load(withToken(here, url), trail.slice(0, -1))
    else {
      setLoaded(url)
      load(goTo, [])
    }
  }
  const go = (event: FormEvent) => {
    event.preventDefault()
    if (url === undefined || address === undefined) return
    let to: URL
    try {
      to = new URL(address.trim(), new URL(here ?? url, window.location.href))
    } catch {
      return
    }
    if (to.protocol !== 'http:' && to.protocol !== 'https:') return
    load(withToken(to.href, url), trail)
  }

  const openTab = () => {
    if (url === undefined) return
    // Not `noopener`: the page talks back to this window, as the frame does.
    const tab = window.open(url, '_blank')
    if (tab) tabs.current.add(tab)
  }

  return (
    <aside className="vs-preview" aria-label={t('document.preview')} data-testid="preview">
      <header className="vs-preview-head">
        <strong>{t('document.preview')}</strong>
        <span className="vs-preview-actions">
          {'url' in link ? (
            <>
              <Select
                aria-label={t('preview.width')}
                className="vs-rt-select"
                value={width}
                options={WIDTHS.map((option) => ({ value: option.value, label: t(option.label) }))}
                onChange={(next) => setWidth(next ?? 'fill')}
              />
              <ButtonLink
                size="sm"
                variant="quiet"
                icon={icons.External}
                className="vs-preview-open"
                aria-label={t('preview.newTab')}
                href={link.url}
                target="_blank"
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
                  event.preventDefault()
                  openTab()
                }}
              >
                <span className="vs-btn-text">{t('preview.newTab')}</span>
              </ButtonLink>
            </>
          ) : null}
          <IconButton size="sm" icon={icons.Close} label={t('ui.close')} onClick={onClose} />
        </span>
      </header>
      {'url' in link ? (
        <form className="vs-preview-nav" onSubmit={go}>
          <IconButton
            size="sm"
            icon={icons.ArrowLeft}
            label={t('preview.back')}
            disabled={trail.length < 2}
            onClick={back}
          />
          <IconButton size="sm" icon={icons.Reload} label={t('preview.reload')} onClick={reload} />
          <TextInput
            className="vs-preview-address"
            aria-label={t('preview.address')}
            aria-describedby={here !== undefined ? hintId : undefined}
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="go"
            value={address ?? shownAddress(here ?? goTo ?? loaded ?? link.url, link.url)}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && address !== undefined) {
                event.preventDefault()
                setAddress(undefined)
              }
            }}
          />
        </form>
      ) : null}
      {here !== undefined ? (
        <p id={hintId} className="vs-preview-hint">
          {t('preview.hint')}
        </p>
      ) : null}
      {'url' in link ? (
        <div className="vs-preview-body">
          <iframe
            ref={frame}
            key={reloads}
            src={goTo ?? loaded ?? link.url}
            title={t('preview.frame')}
            className="vs-preview-frame"
            style={width === 'fill' ? { width: '100%' } : { width: `${width}px`, maxWidth: '100%' }}
          />
        </div>
      ) : (
        <Banner tone="warn" title={t('preview.unavailable')}>
          {link.problem}
        </Banner>
      )}
    </aside>
  )
}

type UsedBy = BuiltinOutput<'documents.usedBy'>

/** The documents that reference this one, read again after every write. */
export function useUsedBy(id: string | undefined): Loaded<UsedBy> {
  const { api, version } = useStudio()
  return useLoad<UsedBy>(
    async () => (id === undefined ? { items: [], more: false } : api['documents.usedBy']({ id, limit: 50 })),
    [id, version],
  )
}

/** The Used by view: the documents that reference this one, anywhere inside them. */
export function UsedByView({ found }: { found: Loaded<UsedBy> }) {
  const { manifest } = useStudio()
  const t = useT()
  const items = found.data?.items ?? []
  return (
    <section className="vs-used-by" data-testid="used-by" aria-busy={found.loading || undefined}>
      {found.error ? <Banner tone="danger">{found.error.message}</Banner> : null}
      {found.data && items.length === 0 ? (
        <EmptyState title={t('usedBy.none')} icon={icons.Link}>
          {t('usedBy.none.hint')}
        </EmptyState>
      ) : null}
      {items.length > 0 ? (
        <ul className="vs-rows" aria-label={t('usedBy.label')}>
          {items.map((item) => {
            const type = findType(manifest, item._type)
            return (
              <li key={item._id}>
                <ListRow
                  href={`#${docRoute(item._id)}`}
                  leading={<StatusDot state={item._status === 'draft' ? 'draft' : 'published'} />}
                  title={item.title || item._id}
                  meta={[type ? typeLabel(type) : item._type, item._locale ?? ''].filter(Boolean).join(' · ')}
                />
              </li>
            )
          })}
        </ul>
      ) : null}
      {found.data?.more ? <p className="vs-muted">{t('usedBy.more', { count: 50 })}</p> : null}
    </section>
  )
}
