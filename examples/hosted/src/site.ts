/**
 * The site's pages, rendered on each request from published content. A real
 * app would use its framework's templates; plain strings keep this short.
 */
import type { Client } from '@vandracms/client'
import type { Schema } from '../schema.ts'

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

type Block = { _type: string; style?: string; children?: { text?: string }[] }

function paragraphs(body: unknown): string {
  if (!Array.isArray(body)) return ''
  return (body as Block[])
    .filter((block) => block._type === 'block')
    .map((block) => {
      const text = escapeHtml((block.children ?? []).map((child) => child.text ?? '').join(''))
      const tag = block.style && /^h[1-6]$/.test(block.style) ? block.style : 'p'
      return `<${tag}>${text}</${tag}>`
    })
    .join('\n')
}

export async function renderPage(content: Client<Schema>, pathname: string): Promise<Response> {
  const settings = await content.singleton('settings').select({
    title: true,
    homepage: { _id: true },
    navigation: { _id: true, title: true, slug: true },
  })
  const pages = content.from('page').select({ _id: true, title: true, description: true, body: true })
  const slug = decodeURIComponent(pathname.replace(/^\/+|\/+$/g, ''))
  const page = slug
    ? await pages.where({ slug }).first()
    : settings
      ? await pages.byId(settings.homepage._id)
      : null
  if (!page || (slug && page._id === settings?.homepage._id))
    return new Response('<!doctype html><title>Not found</title><h1>Not found</h1>', {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })

  const home = settings?.homepage._id
  const nav = (settings?.navigation ?? [])
    .filter((item) => item !== null)
    .map(
      (item) =>
        `<a href="${item._id === home ? '/' : `/${escapeHtml(item.slug)}`}">${escapeHtml(item.title)}</a>`,
    )
    .join(' · ')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(page.title)} | ${escapeHtml(settings?.title ?? '')}</title>
${page.description ? `<meta name="description" content="${escapeHtml(page.description)}">` : ''}
</head>
<body>
<nav>${nav}</nav>
<main>
<h1>${escapeHtml(page.title)}</h1>
${paragraphs(page.body)}
</main>
</body>
</html>`
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
}
