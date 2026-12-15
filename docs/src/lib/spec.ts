/**
 * The specification, read from spec/ at the root of the repository while the
 * site builds. The Markdown files there are the source; nothing is copied.
 */
interface SpecModule {
  compiledContent(): string | Promise<string>
  rawContent(): string
}

const files = import.meta.glob<SpecModule>('../../../spec/*.md', { eager: true })

export interface SpecPage {
  /** The file name without `.md`, such as `05-queries`. The README is `index`. */
  slug: string
  title: string
  html: string
}

/** Links between sections name the Markdown files. On the site they are pages. */
function siteLinks(html: string): string {
  return html.replace(
    /href="(README|[0-9]{2}-[a-z0-9-]+)\.md(#[^"]*)?"/g,
    (_all, name: string, hash?: string) => {
      const path = name === 'README' ? '/spec/' : `/spec/${name}/`
      return `href="${path}${hash ?? ''}"`
    },
  )
}

async function page(path: string, file: SpecModule): Promise<SpecPage> {
  const name = path.slice(path.lastIndexOf('/') + 1, -'.md'.length)
  const html = siteLinks(await file.compiledContent())
  const heading = /^# (.+)$/m.exec(file.rawContent())
  return {
    slug: name === 'README' ? 'index' : name,
    title: heading?.[1] ?? name,
    // The page draws the title itself.
    html: html.replace(/<h1[^>]*>.*?<\/h1>/s, ''),
  }
}

/** Every page of the spec: the README first, then the sections in order. */
export async function getSpecPages(): Promise<SpecPage[]> {
  const pages = await Promise.all(Object.entries(files).map(([path, file]) => page(path, file)))
  return pages.sort((a, b) =>
    a.slug === 'index' ? -1 : b.slug === 'index' ? 1 : a.slug.localeCompare(b.slug),
  )
}
