/**
 * The default refresh: fetch the page again and change the document in
 * place to match it. Nodes that are the same are kept, so the scroll
 * position, focus, open `<details>`, video playback and anything a script
 * attached to an element survive; only what changed is touched, and the
 * page never goes blank. Works for any site that renders on the server,
 * whatever the framework.
 *
 * Scripts are not run again. A page whose content is drawn in the browser
 * from data should pass its own `refresh` to `enablePreview` that loads
 * the data again.
 */

/** An element the morph leaves alone, along with everything inside it. */
export const KEEP_ATTRIBUTE = 'data-vandra-keep'

function keep(node: Node): boolean {
  return node.nodeType === 1 && (node as Element).hasAttribute(KEEP_ATTRIBUTE)
}

function idOf(node: Node): string | undefined {
  return node.nodeType === 1 ? (node as Element).id || undefined : undefined
}

/** Whether `from` can be turned into `to` rather than replaced. */
function same(from: Node, to: Node): boolean {
  if (from.nodeType !== to.nodeType) return false
  if (from.nodeType !== 1) return true
  const a = from as Element
  const b = to as Element
  return a.tagName === b.tagName && (a.id || undefined) === (b.id || undefined)
}

function syncAttributes(from: Element, to: Element): void {
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name)
  for (const { name, value } of [...to.attributes])
    if (from.getAttribute(name) !== value) from.setAttribute(name, value)
}

/** What a form control shows is its own state, unless the editor is using it. */
function syncControl(from: Element, to: Element): void {
  if (from === from.ownerDocument.activeElement) return
  if (from instanceof HTMLInputElement && to instanceof HTMLInputElement) {
    if (from.value !== to.value) from.value = to.value
    if (from.checked !== to.checked) from.checked = to.checked
  } else if (from instanceof HTMLTextAreaElement && to instanceof HTMLTextAreaElement) {
    if (from.value !== to.value) from.value = to.value
  }
}

function morphNode(from: Node, to: Node): void {
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue
    return
  }
  const element = from as Element
  // A script that already ran stays as it is, and is not run again.
  if (element.tagName === 'SCRIPT' || keep(element)) return
  syncAttributes(element, to as Element)
  syncControl(element, to as Element)
  morphChildren(element, to as Element)
}

/** Make `parent`'s children match `target`'s, keeping nodes that match. */
export function morphChildren(parent: Node, target: Node): void {
  const byId = new Map<string, Node>()
  for (const child of parent.childNodes) {
    const id = idOf(child)
    if (id) byId.set(id, child)
  }
  let current: Node | null = parent.firstChild
  for (const wanted of [...target.childNodes]) {
    // Kept nodes stay where they are and are stepped over.
    while (current && keep(current)) current = current.nextSibling
    const id = idOf(wanted)
    const match = id ? byId.get(id) : undefined
    if (match && match !== current && match.parentNode === parent && same(match, wanted)) {
      parent.insertBefore(match, current)
      morphNode(match, wanted)
      continue
    }
    if (current && same(current, wanted) && (!idOf(current) || idOf(current) === id)) {
      morphNode(current, wanted)
      current = current.nextSibling
      continue
    }
    parent.insertBefore(parent.ownerDocument!.importNode(wanted, true), current)
  }
  while (current) {
    const next: Node | null = current.nextSibling
    if (!keep(current)) parent.removeChild(current)
    current = next
  }
}

/** Bring the head up to date: the title and meta tags, and any stylesheet the page did not have. */
function morphHead(head: HTMLHeadElement, next: HTMLHeadElement): void {
  const doc = head.ownerDocument
  if (next.querySelector('title') && doc.title !== next.ownerDocument.title)
    doc.title = next.ownerDocument.title
  const metaKey = (meta: Element) => meta.getAttribute('name') ?? meta.getAttribute('property')
  for (const meta of next.querySelectorAll('meta[name], meta[property]')) {
    const key = metaKey(meta)!
    const mine = [...head.querySelectorAll('meta[name], meta[property]')].find((one) => metaKey(one) === key)
    if (!mine) head.append(doc.importNode(meta, true))
    else syncAttributes(mine, meta)
  }
  const have = new Set(
    [...head.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.getAttribute('href')),
  )
  for (const link of next.querySelectorAll('link[rel="stylesheet"]'))
    if (!have.has(link.getAttribute('href'))) head.append(doc.importNode(link, true))
}

/** Make the current document match the HTML of a new copy of the page. */
export function morphDocument(html: string, doc: Document = document): void {
  const next = new DOMParser().parseFromString(html, 'text/html')
  syncAttributes(doc.documentElement, next.documentElement)
  morphHead(doc.head, next.head)
  syncAttributes(doc.body, next.body)
  morphChildren(doc.body, next.body)
}

/**
 * Fetch the page again and morph the document to match it. The request
 * carries the page's cookies and its query string, so a preview token in
 * the URL still applies.
 */
export async function morphPage(url: string = location.href): Promise<void> {
  const response = await fetch(url, {
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'text/html' },
  })
  if (!response.ok && response.status !== 404)
    throw new Error(`Reloading the page answered ${response.status}.`)
  morphDocument(await response.text())
}
