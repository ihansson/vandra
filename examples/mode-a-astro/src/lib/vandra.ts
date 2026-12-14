import { createClient } from '@vandra/client'
import config from '../../vandra.config'

/**
 * Reads content in this process, straight from content/, while the site
 * builds. Published content only: drafts never reach the site.
 */
export const vandra = createClient({ config })

const pageFields = { _id: true, title: true, slug: true, description: true, image: true, body: true } as const

export const getSettings = () =>
  vandra.singleton('settings').select({
    title: true,
    description: true,
    homepage: { _id: true },
    navigation: { _id: true, title: true, slug: true },
  })

/** The page at "/": the one settings.homepage points to. */
export async function getHomepage() {
  const settings = await getSettings()
  return settings ? vandra.from('page').select(pageFields).byId(settings.homepage._id) : null
}

export function getPageBySlug(slug: string) {
  return vandra.from('page').select(pageFields).where({ slug }).first()
}

/** The slug of every page except the homepage, which is served at "/". */
export async function getPageSlugs(): Promise<string[]> {
  const [settings, pages] = await Promise.all([
    getSettings(),
    vandra.from('page').select({ _id: true, slug: true }),
  ])
  return pages.filter((page) => page._id !== settings?.homepage._id).map((page) => page.slug)
}

/** The URL of a page, given the homepage's id. */
export function pagePath(page: { _id: string; slug: string }, homepageId: string | undefined): string {
  return page._id === homepageId ? '/' : `/${page.slug}`
}

export type Page = NonNullable<Awaited<ReturnType<typeof getPageBySlug>>>
