import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getPageBySlug, getPageSlugs } from '../../lib/vandra'
import { PageView } from '../page-view'

type Props = { params: Promise<{ slug: string }> }

/**
 * "/<slug>" for every page except the homepage, and in preview for the homepage
 * too. `dynamicParams` stays on: the build only writes these pages, and the dev
 * server then renders each request afresh, which live preview needs.
 */
export async function generateStaticParams() {
  const slugs = await getPageSlugs()
  // A static export needs at least one path here, even when the homepage is the only page.
  return slugs.length > 0 ? slugs.map((slug) => ({ slug })) : [{ slug: '_' }]
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await getPageBySlug((await params).slug)
  return { title: page?.title, description: page?.description }
}

export default async function Page({ params }: Props) {
  const page = await getPageBySlug((await params).slug)
  if (!page) notFound()
  return <PageView page={page} />
}
