import { VandraPreview } from '@vandracms/preview/next'
import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { getSettings, pagePath, preview, vandraUrl } from '../lib/vandra'
import './styles.css'

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings()
  const title = settings?.title ?? 'My site'
  return { title: { default: title, template: `%s | ${title}` }, description: settings?.description }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const settings = await getSettings()
  return (
    <html lang="en">
      <body>
        {preview ? (
          <>
            <p className="preview">Preview: drafts are shown. The built site shows published content only.</p>
            {/* Updates the page in place as the Studio saves, and opens a field when its text is clicked. */}
            <VandraPreview server={vandraUrl} />
          </>
        ) : null}
        <header>
          <Link href="/" className="site-title">
            {settings?.title ?? 'My site'}
          </Link>
          <nav>
            {settings?.navigation?.map((page) => (
              <Link key={page._id} href={pagePath(page, settings.homepage._id)}>
                {page.title}
              </Link>
            ))}
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  )
}
