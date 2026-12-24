import { defineStudioPlugin, type Query, type SchemaManifest, type TypeManifest } from '@vandracms/core'
import type { DocumentViewProps, ToolProps } from '@vandracms/studio'
import { Banner, EmptyState, ListRow, Stack } from '@vandracms/ui'
import { type ComponentType, useEffect, useState } from 'react'

// ---------------------------------------------------------------------------
// A view: the headings of every rich text field, as a tab on each document.
// ---------------------------------------------------------------------------

interface Heading {
  key: string
  level: number
  text: string
}

type Block = { _key?: string; _type?: string; style?: string; children?: Array<{ text?: string }> }

/** The h1 to h4 blocks of a document's rich text fields, in field order. */
export function outline(schemaType: TypeManifest, document: Record<string, unknown> | null): Heading[] {
  const headings: Heading[] = []
  for (const [name, field] of Object.entries(schemaType.fields)) {
    const value = document?.[name]
    if (field.kind !== 'richText' || !Array.isArray(value)) continue
    for (const block of value as Block[]) {
      const level = /^h([1-4])$/.exec(block.style ?? '')?.[1]
      if (block._type !== 'block' || !level) continue
      const text = (block.children ?? []).map((child) => child.text ?? '').join('')
      headings.push({ key: `${name}:${block._key}`, level: Number(level), text })
    }
  }
  return headings
}

function Outline({ schemaType, document }: DocumentViewProps) {
  const headings = outline(schemaType, document)
  if (headings.length === 0) return <EmptyState title="No headings yet" />
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {headings.map((heading) => (
        <li key={heading.key} style={{ paddingInlineStart: `${(heading.level - 1) * 1.25}rem` }}>
          {heading.text || <em>Empty heading</em>}
        </li>
      ))}
    </ol>
  )
}

// ---------------------------------------------------------------------------
// A tool: drafts nobody has touched for a while, on a screen of its own.
// ---------------------------------------------------------------------------

/** The query for drafts last changed before `days` ago, oldest first. */
export function staleDraftsQuery(manifest: SchemaManifest, days: number, now = Date.now()): Query {
  const before = new Date(now - days * 24 * 60 * 60 * 1000).toISOString()
  // The project's own types: not core's `vandra.*` types, and not those of plugins.
  const types = manifest.types.filter((type) => !type.plugin && !type.name.startsWith('vandra.'))
  const pick = (type: TypeManifest) => ({
    _id: true as const,
    _type: true as const,
    _updatedAt: true as const,
    ...(type.fields.title ? { title: true as const } : {}),
  })
  return {
    from: types.map((type) => type.name),
    perspective: 'draft',
    where: { _status: 'draft', _updatedAt: { lt: before } },
    // A selection across several types is keyed by type name.
    select:
      types.length === 1 ? pick(types[0]!) : Object.fromEntries(types.map((type) => [type.name, pick(type)])),
    orderBy: [{ field: '_updatedAt', direction: 'asc' }],
    limit: 50,
  }
}

interface Row {
  _id: string
  _type: string
  _updatedAt: string
  title?: string
}

function StaleDrafts({ manifest, api, navigate }: ToolProps) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api['documents.query'](staleDraftsQuery(manifest, 30))
      .then((result) => setRows(result.items as Row[]))
      .catch((reason: Error) => setError(reason.message))
  }, [api, manifest])

  if (error)
    return (
      <Banner tone="danger" title="Could not load the drafts">
        {error}
      </Banner>
    )
  if (!rows) return <p aria-busy="true">Loading…</p>
  if (rows.length === 0) return <EmptyState title="No drafts older than 30 days" />
  return (
    <Stack gap={0}>
      {rows.map((row) => (
        <ListRow
          key={row._id}
          title={row.title ?? row._id}
          meta={`${row._type}, last changed ${new Date(row._updatedAt).toLocaleDateString()}`}
          onSelect={() => navigate(`/doc/${row._id}`)}
        />
      ))}
    </Stack>
  )
}

/** The Studio plugin: one view and one tool. */
export function editorialStudio() {
  return defineStudioPlugin<ComponentType<any>>({
    name: 'editorial',
    views: { outline: { title: 'Outline', component: Outline } },
    tools: { 'stale-drafts': { title: 'Stale drafts', component: StaleDrafts } },
  })
}
