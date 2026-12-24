/**
 * The harness's stand-in for a project's own site: one post page. As a real
 * frontend would, it hands the preview token from its address to the client,
 * which then reads the one draft the token was issued for (spec section 09).
 * The core instance lives in the Studio page that frames (or opened) this one.
 *
 * It is a real `@vandracms/preview` page: the query asks for source markers, so
 * click to edit shows on its text, and each save redraws it in place, as a
 * framework adapter's `refresh` would, without loading it again.
 */
import { createClient } from '@vandracms/client'
import type { Core } from '@vandracms/core'
import { enablePreview, stegaClean } from '@vandracms/preview'

type Span = { _key?: string; text?: string }
type Block = { _key?: string; _type?: string; style?: string; children?: Span[] }
type Post = { title?: string; excerpt?: string; body?: Block[]; _status?: string }

const params = new URLSearchParams(window.location.search)
const page = document.getElementById('page') as HTMLElement
const host = (window.parent !== window ? window.parent : window.opener) as { __vandra?: Core } | null
const core = host?.__vandra
const token = params.get('vandra-preview') ?? undefined

const HEADINGS: Record<string, string> = { h2: 'h2', h3: 'h3', h4: 'h4', blockquote: 'blockquote' }

function element(tag: string, text: string): HTMLElement {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

async function render(client: ReturnType<typeof createClient>) {
  const { items } = await client.documents.query({
    from: 'post',
    where: { slug: params.get('slug') ?? '' },
    perspective: token ? 'draft' : 'published',
    limit: 1,
    stega: true,
  })
  const post = items[0] as Post | undefined
  if (!post) {
    page.replaceChildren(element('p', 'There is no post at this address.'))
    return
  }
  const out: Node[] = [element('h1', post.title ?? '')]
  if (post._status === 'draft') {
    const flag = document.createElement('p')
    flag.append(Object.assign(element('span', 'Draft'), { className: 'flag' }))
    out.push(flag)
  }
  if (post.excerpt) out.push(Object.assign(element('p', post.excerpt), { className: 'excerpt' }))
  for (const block of post.body ?? []) {
    if (block._type !== 'block' || !Array.isArray(block.children)) continue
    const node = document.createElement(HEADINGS[block.style ?? ''] ?? 'p')
    // One element per span, so a click lands on the span's own marker.
    for (const span of block.children) node.append(element('span', span.text ?? ''))
    out.push(node)
  }
  // Links to other posts, to move around the site in the pane.
  const others = await client.documents.query({
    from: 'post',
    perspective: 'published',
    limit: 4,
    stega: true,
  })
  const list = document.createElement('ul')
  for (const other of others.items as Array<{ title?: string; slug?: string }>) {
    const slug = other.slug === undefined ? '' : stegaClean(other.slug)
    if (!slug || slug === params.get('slug')) continue
    const item = document.createElement('li')
    item.append(
      Object.assign(element('a', other.title ?? slug), { href: `?slug=${encodeURIComponent(slug)}` }),
    )
    list.append(item)
  }
  if (list.childElementCount) out.push(element('h2', 'More posts'), list)
  page.replaceChildren(...out)
}

if (!core) page.textContent = 'Open this page from the Studio’s preview pane.'
else {
  const client = createClient({ core, ...(token ? { previewToken: token } : {}) })
  await render(client)
  enablePreview({ refresh: () => render(client), settleMs: 0 })
}
