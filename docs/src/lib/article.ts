/** What the site adds to the HTML of an article: heading links, the "On this page" list, and scrolling tables. */
export interface Heading {
  id: string
  /** Plain text, with the entities of the HTML left as they are. */
  html: string
  depth: 2 | 3
}

/** An id for a heading, as GitHub makes them for the specification's Markdown. */
export function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z0-9#]+;/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
}

export function article(source: string): { html: string; headings: Heading[] } {
  const headings: Heading[] = []
  const taken = new Set<string>()
  const html = source
    .replace(/<h([23])([^>]*)>(.*?)<\/h\1>/gs, (_all, level: string, attributes: string, inner: string) => {
      let id = /\bid="([^"]*)"/.exec(attributes)?.[1]
      if (!id) {
        const base = slugOf(inner) || 'section'
        id = base
        for (let n = 1; taken.has(id); n++) id = `${base}-${n}`
      }
      taken.add(id)
      const text = inner.replace(/<[^>]+>/g, '')
      headings.push({ id, html: text, depth: level === '2' ? 2 : 3 })
      return `<h${level} id="${id}">${inner}<a class="anchor" href="#${id}" aria-label="Link to this section"></a></h${level}>`
    })
    .replace(/<table>/g, '<div class="table"><table>')
    .replace(/<\/table>/g, '</table></div>')
  return { html, headings }
}

/** The headings "On this page" lists: sections only when a page has too many subsections to scan. */
export function outline(headings: Heading[]): Heading[] {
  const all = headings.length <= 20 ? headings : headings.filter((heading) => heading.depth === 2)
  return all.length > 1 ? all : []
}
