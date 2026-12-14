import { PortableText, type PortableTextComponents } from '@portabletext/react'
import type { Page } from '../lib/vandra'

/** How the body's custom blocks are shown. Text, lists and links need nothing here. */
const components: PortableTextComponents = {
  types: {
    code: ({ value }) => (
      <pre>
        <code className={value.language ? `language-${value.language}` : undefined}>{value.code}</code>
      </pre>
    ),
    image: ({ value }) => <img src={value.src} alt={value.alt ?? ''} title={value.title} />,
    table: ({ value }) => {
      const [head, ...rows] = (value.rows ?? []) as Array<{ _key: string; cells?: string[] }>
      // Cells are plain strings with no key of their own, always in column order.
      const cells = (row: { cells?: string[] } | undefined, Cell: 'th' | 'td') =>
        // biome-ignore lint/suspicious/noArrayIndexKey: a cell's place is its identity
        row?.cells?.map((cell, i) => <Cell key={i}>{cell}</Cell>)
      return (
        <table>
          <thead>
            <tr>{cells(head, 'th')}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row._key}>{cells(row, 'td')}</tr>
            ))}
          </tbody>
        </table>
      )
    },
    horizontalRule: () => <hr />,
  },
}

export function PageView({ page }: { page: Page }) {
  return (
    <article>
      <h1>{page.title}</h1>
      {page.description ? <p className="lead">{page.description}</p> : null}
      {page.image ? (
        <img
          src={page.image.url}
          alt={page.image.alt ?? ''}
          width={page.image.width}
          height={page.image.height}
        />
      ) : null}
      {page.body ? <PortableText value={page.body} components={components} /> : null}
    </article>
  )
}
