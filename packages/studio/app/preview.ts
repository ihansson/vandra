/**
 * The harness's stand-in for a project's own site: one post page. As a real
 * frontend would, it hands the preview token from its address to the client,
 * which then reads the one draft the token was issued for (spec section 09).
 * The core instance lives in the Studio page that frames this one.
 */
import { createClient } from '@vandra/client'
import type { Core } from '@vandra/core'

const params = new URLSearchParams(window.location.search)
const page = document.getElementById('page') as HTMLElement
const core = (window.parent as unknown as { __vandra?: Core }).__vandra
const token = params.get('vandra-preview') ?? undefined

if (!core) page.textContent = 'Open this page from the Studio’s preview pane.'
else {
  const client = createClient({ core, ...(token ? { previewToken: token } : {}) })
  const { items } = await client.documents.query({
    from: 'post',
    where: { slug: params.get('slug') ?? '' },
    perspective: token ? 'draft' : 'published',
    limit: 1,
  })
  const post = items[0] as { title?: string; excerpt?: string; _status?: string } | undefined
  page.replaceChildren()
  if (!post) page.textContent = 'There is no post at this address.'
  else {
    const title = document.createElement('h1')
    title.textContent = post.title ?? ''
    page.append(title)
    if (post._status === 'draft') {
      const flag = document.createElement('p')
      flag.innerHTML = '<span class="flag">Draft</span>'
      page.append(flag)
    }
    const excerpt = document.createElement('p')
    excerpt.textContent = post.excerpt ?? ''
    page.append(excerpt)
  }
}
