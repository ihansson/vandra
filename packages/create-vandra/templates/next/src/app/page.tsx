import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getHomepage } from '../lib/vandra'
import { PageView } from './page-view'

/** "/" shows the page chosen as the homepage in Settings. */
export async function generateMetadata(): Promise<Metadata> {
  const page = await getHomepage()
  return { description: page?.description }
}

export default async function Home() {
  const page = await getHomepage()
  if (!page) notFound()
  return <PageView page={page} />
}
