import type { APIRoute, GetStaticPaths } from 'astro'
import data from '../../../data/directory.json'
import { type Badge, badgeSlug, badgeSvg, type DirectoryData } from '../../../lib/directory'

/** A badge for every listed connector, at `/directory/badge/<name>.svg`, for its README to link to. */
export const getStaticPaths = (() =>
  (data as DirectoryData).entries
    .filter((entry) => entry.badge.status !== 'none')
    .map((entry) => ({
      params: { slug: badgeSlug(entry.name) },
      props: { badge: entry.badge },
    }))) satisfies GetStaticPaths

export const GET: APIRoute<{ badge: Badge }> = ({ props }) =>
  new Response(badgeSvg(props.badge), { headers: { 'content-type': 'image/svg+xml' } })
