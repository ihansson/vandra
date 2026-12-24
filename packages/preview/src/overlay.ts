/**
 * Click to edit (spec section 09, "Seeing where content comes from"). The
 * page's text carries invisible source markers when its query asked for
 * them. The overlay finds them, outlines the element under the pointer
 * that shows marked text with the name of its field, and on a click opens
 * that field in the Studio instead of following the page's own link.
 *
 * A small switch in the corner turns clicking through on and off, so the
 * page's links can still be followed. Holding Alt flips it for one click.
 * The overlay draws in a shadow root, so the site's styles cannot reach it
 * and its styles cannot reach the site.
 */
import { hasStega, type StegaSource, stegaSources } from '@vandracms/core/stega'
import { KEEP_ATTRIBUTE } from './morph.js'

/** Attributes that people read, and may hold marked text. */
const TEXT_ATTRIBUTES = ['alt', 'title', 'aria-label', 'placeholder'] as const
const STORAGE_KEY = 'vandra.preview.edit'

export interface OverlayOptions {
  /** Open the field a click landed on. */
  onEdit(source: StegaSource): void
  /** Whether clicking opens fields when the page loads. Remembered for the tab after the first change. */
  enabled?: boolean
}

export interface Overlay {
  /** Find the marked text again, after the page changed. Runs on its own after DOM changes. */
  scan(): void
  /** The source of the element a click on `target` would open, if any. */
  sourceAt(target: EventTarget | null): StegaSource | undefined
  destroy(): void
}

function label(source: StegaSource): string {
  const field = source.path
    .filter((segment): segment is string => typeof segment === 'string')
    .filter((segment) => segment !== 'children' && segment !== 'text')
    .join(' › ')
  return field ? `${source.type} › ${field}` : source.type
}

function readEnabled(fallback: boolean): boolean {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY)
    return stored === null ? fallback : stored === 'on'
  } catch {
    return fallback
  }
}

function writeEnabled(on: boolean): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, on ? 'on' : 'off')
  } catch {}
}

/*
 * Ink, not a colour (spec section 14): the overlay draws on the project's own
 * site, so it carries its own contrast. Every mark is ink with a light halo
 * around it, which holds on a light page (the ink shows) and on a dark one
 * (the halo shows), and claims no brand colour of its own.
 */
const INK = '#161a22'
const HALO = 'rgb(255 255 255 / 0.92)'
const STYLES = `
:host { all: initial; }
.box { position: fixed; pointer-events: none; z-index: 2147483646; display: none;
  outline: 2px solid ${INK}; outline-offset: 2px; border-radius: 3px;
  box-shadow: 0 0 0 4px ${HALO}, 0 0 0 6px ${INK}33; }
.tag { position: absolute; left: -4px; bottom: calc(100% + 6px); white-space: nowrap;
  font: 500 11px/1.4 system-ui, sans-serif; color: #fff; background: ${INK}; padding: 1px 6px; border-radius: 3px;
  box-shadow: 0 0 0 2px ${HALO}; }
.switch { position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; display: inline-flex; gap: 6px;
  align-items: center; font: 500 12px/1 system-ui, sans-serif; color: ${INK}; background: #fff;
  border: 1px solid ${INK}; border-radius: 999px; padding: 6px 10px; cursor: pointer;
  box-shadow: 0 0 0 2px ${HALO}, 0 2px 6px rgb(0 0 0 / 0.25); }
.switch[aria-pressed="true"] { color: #fff; background: ${INK}; }
.switch:focus-visible { outline: none; box-shadow: 0 0 0 2px ${HALO}, 0 0 0 4px ${INK}, 0 0 0 6px ${HALO}; }
.dot { width: 8px; height: 8px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid currentColor; }
.switch[aria-pressed="true"] .dot { background: currentColor; }
@media (forced-colors: active) {
  .box { outline-color: Highlight; box-shadow: none; }
  .tag { color: HighlightText; background: Highlight; box-shadow: none; }
  .switch { color: ButtonText; background: ButtonFace; border-color: ButtonText; box-shadow: none; }
  .switch[aria-pressed="true"] { color: HighlightText; background: Highlight; }
  .switch:focus-visible { outline: 2px solid ButtonText; outline-offset: 2px; }
}
`

export function createOverlay(options: OverlayOptions): Overlay {
  // Rebuilt on every scan, since a morph may reuse an element for other text.
  let sources = new Map<Element, StegaSource>()
  let enabled = readEnabled(options.enabled ?? true)
  let hovered: Element | undefined
  let alt = false

  const host = document.createElement('vandra-preview')
  host.setAttribute(KEEP_ATTRIBUTE, '')
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>${STYLES}</style><div class="box"><span class="tag"></span></div><button class="switch" type="button"><span class="dot"></span><span class="text"></span></button>`
  const box = root.querySelector<HTMLElement>('.box')!
  const tag = root.querySelector<HTMLElement>('.tag')!
  const toggle = root.querySelector<HTMLButtonElement>('.switch')!
  const toggleText = root.querySelector<HTMLElement>('.text')!

  const active = () => enabled !== alt
  function drawSwitch() {
    toggle.setAttribute('aria-pressed', String(enabled))
    toggleText.textContent = enabled ? 'Click to edit: on' : 'Click to edit: off'
    toggle.title =
      'Clicking marked text opens its field in the Studio. Hold Alt to do the other thing for one click.'
    toggle.style.display = sources.size > 0 ? '' : 'none'
  }
  toggle.addEventListener('click', () => {
    enabled = !enabled
    writeEnabled(enabled)
    drawSwitch()
    draw()
  })

  function scan() {
    const found = new Map<Element, StegaSource>()
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue
        const element = node.parentElement
        if (!text || !element || found.has(element) || !hasStega(text)) continue
        const [source] = stegaSources(text)
        if (source) found.set(element, source)
      }
      const selector = TEXT_ATTRIBUTES.map((name) => `[${name}]`).join(',')
      for (const element of document.body.querySelectorAll(selector)) {
        if (found.has(element)) continue
        for (const name of TEXT_ATTRIBUTES) {
          const value = element.getAttribute(name)
          const [source] = value && hasStega(value) ? stegaSources(value) : []
          if (source) {
            found.set(element, source)
            break
          }
        }
      }
    }
    sources = found
    drawSwitch()
  }

  function sourceAt(target: EventTarget | null): StegaSource | undefined {
    return marking(target)?.source
  }

  function marking(target: EventTarget | null): { element: Element; source: StegaSource } | undefined {
    let element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
    while (element && element !== document.body) {
      if (element === host) return undefined
      const source = sources.get(element)
      if (source) return { element, source }
      element = element.parentElement
    }
    return undefined
  }

  function draw() {
    const found = active() && hovered ? marking(hovered) : undefined
    if (!found) {
      box.style.display = 'none'
      return
    }
    const rect = found.element.getBoundingClientRect()
    Object.assign(box.style, {
      display: 'block',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    })
    tag.textContent = label(found.source)
  }

  const onMove = (event: PointerEvent) => {
    hovered = event.target instanceof Element ? event.target : undefined
    alt = event.altKey
    draw()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Alt') return
    alt = event.type === 'keydown'
    draw()
  }
  const onClick = (event: MouseEvent) => {
    if (enabled === event.altKey) return
    const found = marking(event.target)
    if (!found) return
    event.preventDefault()
    event.stopPropagation()
    options.onEdit(found.source)
  }
  const onScroll = () => draw()

  let frame = 0
  const observer = new MutationObserver((records) => {
    if (records.every((record) => host.contains(record.target))) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      scan()
      draw()
    })
  })

  document.documentElement.append(host)
  document.addEventListener('pointermove', onMove, true)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('keyup', onKey, true)
  document.addEventListener('click', onClick, true)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onScroll)
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  scan()

  return {
    scan,
    sourceAt,
    destroy() {
      observer.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('pointermove', onMove, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('keyup', onKey, true)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
      host.remove()
    },
  }
}
