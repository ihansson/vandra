import { createCore, defineSchema, defineType, f, LOCAL_ACTOR } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { editorialStudio, outline, staleDraftsQuery } from './editorial.js'

const schema = defineSchema({
  types: [
    defineType({ name: 'post', fields: { title: f.string(), body: f.richText() } }),
    defineType({ name: 'note', fields: { text: f.string() } }),
  ],
})
const manifest = schema.toJSON()
const post = manifest.types[0]!

const heading = (key: string, style: string, text: string) => ({
  _key: key,
  _type: 'block',
  style,
  markDefs: [],
  children: [{ _key: `${key}s`, _type: 'span', text, marks: [] }],
})

describe('editorial Studio plugin', () => {
  it('names its view and tool, with titles for the tab and the rail', () => {
    const plugin = editorialStudio()
    expect(plugin.views.outline?.title).toBe('Outline')
    expect(plugin.tools['stale-drafts']?.title).toBe('Stale drafts')
  })

  it('lists the headings of rich text fields, with their levels', () => {
    const body = [
      heading('a', 'h2', 'Ingredients'),
      heading('b', 'normal', 'Flour'),
      heading('c', 'h3', 'Dry'),
    ]
    expect(outline(post, { title: 'Bread', body })).toEqual([
      { key: 'body:a', level: 2, text: 'Ingredients' },
      { key: 'body:c', level: 3, text: 'Dry' },
    ])
  })

  it('asks core for drafts that have not changed for a month', async () => {
    let now = Date.parse('2026-11-01T00:00:00Z')
    const core = createCore({ schema, store: memoryStore(), now: () => new Date(now) })
    const call = (name: string, input: unknown) => core.call(name, input, { actor: LOCAL_ACTOR })
    await call('documents.create', { type: 'post', id: 'old', document: { title: 'Old' } })
    await call('documents.create', { type: 'note', id: 'note', document: { text: 'Old too' } })
    now = Date.parse('2026-12-14T00:00:00Z')
    await call('documents.create', { type: 'post', id: 'new', document: { title: 'New' } })

    const query = staleDraftsQuery(manifest, 30, Date.parse('2026-12-15T00:00:00Z'))
    const result = (await call('documents.query', query)) as { items: Array<{ _id: string }> }
    expect(result.items.map((row) => row._id).sort()).toEqual(['note', 'old'])
  })
})
