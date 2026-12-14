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
      const [head, ...rows] = (value.rows ?? []) as Array<{ cells?: string[] }>
      return (
        <table>
          <thead>
            <tr>
              {head?.cells?.map((cell, i) => (
                <th key={i}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.cells?.map((cell, i) => (
                  <td key={i}>{cell}</td>
                ))}
              </tr>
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
