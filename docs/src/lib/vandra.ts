import { escapeHTML, toHTML } from '@portabletext/to-html'
import { createClient } from '@vandracms/client'
import config from '../../vandra.config'

/** Reads the docs from content/ while the site builds. Published content only. */
export const vandra = createClient({ config })

export const getSettings = () =>
  vandra
    .singleton('settings')
    .select({ title: true, description: true, sidebar: { _id: true, title: true, slug: true } })

export function getDoc(slug: string) {
  return vandra
    .from('doc')
    .select({ title: true, slug: true, summary: true, body: true })
    .where({ slug })
    .first()
}

export async function getSlugs(): Promise<string[]> {
  return (await vandra.from('doc').select({ slug: true })).map((doc) => doc.slug)
}

export type Doc = NonNullable<Awaited<ReturnType<typeof getDoc>>>

/** Table cells are plain strings, with `code` in backticks. */
function cell(text: string): string {
  return escapeHTML(text).replace(/`([^`]+)`/g, '<code>$1</code>')
}

/** Rich text to HTML, with code blocks as <pre> and table blocks as <table>. */
export function bodyHtml(body: Doc['body']): string {
  if (!body) return ''
  return toHTML(body as Parameters<typeof toHTML>[0], {
    components: {
      types: {
        code: ({ value }: { value: { language?: string; code: string } }) =>
          `<pre data-language="${escapeHTML(value.language ?? '')}"><code>${escapeHTML(value.code)}</code></pre>`,
        table: ({ value }: { value: { rows: { cells?: string[] }[] } }) => {
          const [head, ...rows] = value.rows
          const line = (cells: string[] | undefined, tag: string) =>
            `<tr>${(cells ?? []).map((text) => `<${tag}>${cell(text)}</${tag}>`).join('')}</tr>`
          return `<table><thead>${line(head?.cells, 'th')}</thead><tbody>${rows.map((row) => line(row.cells, 'td')).join('')}</tbody></table>`
        },
      },
    },
  })
}
