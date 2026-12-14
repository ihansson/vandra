import { PortableText } from '@portabletext/react'
import type { Page } from '../lib/vandra'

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
      {page.body ? <PortableText value={page.body} /> : null}
    </article>
  )
}
