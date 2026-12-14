import { describe, expect, it } from 'vitest'
import { schema } from '../app/demo.js'
import {
  actorLabel,
  describeValue,
  diffDocuments,
  operationLabel,
  overlaps,
  pathLabel,
  stepPath,
  timeline,
} from '../src/history.js'

const manifest = schema.toJSON()

describe('differences between two versions', () => {
  it('lists changed, added and removed fields, and leaves system fields out', () => {
    const before = { _id: 'a', _rev: '1', _updatedAt: 'x', title: 'Hi', role: 'Writer', tags: ['a'] }
    const after = { _id: 'a', _rev: '2', _updatedAt: 'y', title: 'Hello', tags: ['a'], featured: true }
    expect(diffDocuments(before, after)).toEqual([
      { path: ['title'], before: 'Hi', after: 'Hello' },
      { path: ['role'], before: 'Writer', after: undefined },
      { path: ['featured'], before: undefined, after: true },
    ])
  })

  it('goes into objects and into keyed array items, matched by key', () => {
    const before = {
      cover: { _ref: 'x', alt: 'Old' },
      blocks: [
        { _key: 'a', _type: 'hero', heading: 'One' },
        { _key: 'b', _type: 'quote', text: 'Two' },
      ],
    }
    const after = {
      cover: { _ref: 'x', alt: 'New' },
      blocks: [
        { _key: 'a', _type: 'hero', heading: 'Uno' },
        { _key: 'c', _type: 'quote', text: 'Three' },
      ],
    }
    expect(diffDocuments(before, after)).toEqual([
      { path: ['cover', 'alt'], before: 'Old', after: 'New' },
      { path: ['blocks', { _key: 'a' }, 'heading'], before: 'One', after: 'Uno' },
      { path: ['blocks', { _key: 'b' }], before: before.blocks[1], after: undefined },
      { path: ['blocks', { _key: 'c' }], before: undefined, after: after.blocks[1] },
    ])
  })

  it('reports a reorder as one change to the whole list', () => {
    const a = { _key: 'a', text: 'A' }
    const b = { _key: 'b', text: 'B' }
    expect(diffDocuments({ items: [a, b] }, { items: [b, a] })).toEqual([
      { path: ['items'], before: [a, b], after: [b, a] },
    ])
  })

  it('finds nothing between equal copies', () => {
    expect(diffDocuments({ _rev: '1', a: [1, 2] }, { _rev: '2', a: [1, 2] })).toEqual([])
  })
})

describe('words for the timeline and the comparison', () => {
  it('names operations', () => {
    expect(operationLabel('documents.patch')).toBe('Edited')
    expect(operationLabel('documents.restore')).toBe('Restored an earlier version')
    expect(operationLabel('shop.syncPrices')).toBe('Sync prices')
  })

  it('names paths from the schema, with block kinds and locales', () => {
    const doc = { blocks: [{ _key: 'a', _type: 'hero', heading: 'One' }] }
    expect(pathLabel(manifest, 'page', ['blocks', { _key: 'a' }, 'heading'], doc)).toBe(
      'Blocks › Hero › Heading',
    )
    expect(pathLabel(manifest, 'settings', ['siteName', 'de'], {})).toBe('Site name › de')
    expect(pathLabel(manifest, 'post', [], {})).toBe('The whole document')
  })

  it('describes values in a line', () => {
    expect(describeValue(undefined)).toBe('—')
    expect(describeValue(['a', 'b'])).toBe('a, b')
    expect(describeValue({ _ref: 'ada' })).toBe('→ ada')
    expect(
      describeValue([
        {
          _type: 'block',
          children: [
            { _type: 'span', text: 'Hello ' },
            { _type: 'span', text: 'there' },
          ],
        },
        { _type: 'callToAction', label: 'Go' },
      ]),
    ).toBe('Hello there\n[Call to action]')
    expect(describeValue({ heading: 'Hi', text: 'There' })).toBe('Heading: Hi; Text: There')
  })

  it('names actors from profiles, then from the Studio’s own actor, then shows the id', () => {
    const profiles = new Map([['github:1', { id: 'github:1', name: 'Ada Lovelace' }]])
    const self = { id: 'local:ian', name: 'Ian' }
    expect(actorLabel('github:1', profiles, self)).toBe('Ada Lovelace')
    expect(actorLabel('local:ian', profiles, self)).toBe('Ian')
    expect(actorLabel('local:ian:mcp', profiles, self)).toBe("Ian's agent")
    expect(actorLabel('token:ci', profiles, self)).toBe('token:ci')
    expect(actorLabel('system:scheduler', profiles, self)).toBe('Vandra')
  })
})

describe('step paths', () => {
  it('give the path a step writes to, and tell when two paths overlap', () => {
    expect(stepPath({ remove: { path: ['blocks'], key: 'a' } })).toEqual(['blocks', { _key: 'a' }])
    expect(overlaps(['blocks'], ['blocks', { _key: 'a' }, 'heading'])).toBe(true)
    expect(overlaps(['title'], ['titleText'])).toBe(false)
  })
})

describe('the timeline', () => {
  it('shows one row per operation, the entry that kept content', () => {
    const at = '2026-12-14T10:00:00.000Z'
    const rows = timeline([
      { rev: 'd1', actor: 'a', time: at, operation: 'documents.publish' },
      { rev: 'p1', actor: 'a', time: at, operation: 'documents.publish', document: { _type: 'post' } },
      { rev: 'd1', actor: 'a', time: at, operation: 'documents.patch', document: { _type: 'post' } },
      { rev: 'x', actor: 'b', time: at, operation: 'documents.patch', document: { _type: 'post' } },
    ])
    expect(rows.map((row) => row.rev)).toEqual(['p1', 'd1', 'x'])
  })

  it('joins the two writes of a publish stamped a millisecond apart, and not two that both kept content', () => {
    const rows = timeline([
      { rev: 'd1', actor: 'a', time: '2026-12-14T10:00:00.001Z', operation: 'documents.publish' },
      {
        rev: 'p1',
        actor: 'a',
        time: '2026-12-14T10:00:00.000Z',
        operation: 'documents.publish',
        document: { _type: 'post' },
      },
      {
        rev: 'p2',
        actor: 'a',
        time: '2026-12-14T09:59:59.800Z',
        operation: 'documents.patch',
        document: { _type: 'post' },
      },
      {
        rev: 'p3',
        actor: 'a',
        time: '2026-12-14T09:59:59.700Z',
        operation: 'documents.patch',
        document: { _type: 'post' },
      },
    ])
    expect(rows.map((row) => row.rev)).toEqual(['p1', 'p2', 'p3'])
  })
})
