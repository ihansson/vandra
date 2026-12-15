/**
 * Focus that would otherwise be lost. When the focused control goes away
 * (a document is deleted, a published draft's Publish button turns off, a
 * conflict replaces the form, a restore opens the Edit view) the browser
 * puts focus on `<body>`, and a keyboard or screen reader user starts again
 * from the top of the page. `useFocusKeeper` puts it on the nearest thing
 * that still makes sense instead (WCAG 2.4.3, focus order).
 *
 * Only when focus was lost because the control vanished, was disabled or
 * went inert: a click on empty space also leaves focus on `<body>`, and
 * that is left alone.
 */
import { useEffect } from 'react'

/** Where to put focus inside a region: a marked target, else its heading, else the region. */
export function focusTargetIn(region: Element | null): HTMLElement | null {
  if (!region) return null
  const marked = region.querySelector<HTMLElement>('[data-focus-target]')
  if (marked) return marked
  const heading = region.querySelector<HTMLElement>('h1')
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1
    return heading
  }
  if (region instanceof HTMLElement) {
    if (!region.hasAttribute('tabindex')) region.tabIndex = -1
    return region
  }
  return null
}

const lost = (element: HTMLElement) =>
  !element.isConnected ||
  (element as HTMLButtonElement).disabled === true ||
  element.closest('[inert]') !== null ||
  element.getClientRects().length === 0

export function useFocusKeeper(root: () => HTMLElement | null) {
  useEffect(() => {
    const home = root()
    if (!home) return
    let last: HTMLElement | null = null
    let region: Element | null = null
    let timer = 0
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      last = target
      region = target.closest('main, nav')
    }
    // After React has drawn what replaces the control, and an overlay has had its turn to return focus.
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const active = document.activeElement
        if (active && active !== document.body) return
        if (!last || !lost(last)) return
        const keep = region?.isConnected && home.contains(region) ? region : null
        const target = focusTargetIn(keep) ?? focusTargetIn(home.querySelector('main'))
        last = null
        target?.focus()
      }, 60)
    }
    const onFocusOut = (event: FocusEvent) => {
      if (!event.relatedTarget) schedule()
    }
    // A removed control does not always send focusout, so changes to the page are watched too.
    const observer = new MutationObserver(() => {
      if (last && (document.activeElement === document.body || document.activeElement === null)) schedule()
    })
    observer.observe(home, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'inert', 'hidden'],
    })
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [root])
}
