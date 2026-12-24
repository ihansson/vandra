import { applyPatchSteps, builtinOperations, type PatchStep, type SchemaManifest } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { STUDIO_OPERATIONS } from '../src/api.js'
import {
  documentTitle,
  humanize,
  indexIssues,
  insertStep,
  issuesAt,
  issuesUnder,
  issuesWithin,
  moveStep,
  moveToStep,
  prefixSteps,
  rekey,
  setStep,
  squashSteps,
} from '../src/model.js'
import { richTextConfig, toSchemaDefinition } from '../src/richtext/schema.js'

describe('the operations the Studio uses', () => {
  it('are all registered operations, so the Studio has no private API', () => {
    const registered = new Set(builtinOperations.map((operation) => operation.name))
    expect([...STUDIO_OPERATIONS].filter((name) => !registered.has(name))).toEqual([])
  })
})

describe('steps', () => {
  const doc = {
    title: 'Hello',
    blocks: [
      { _key: 'a', text: 'A' },
      { _key: 'b', text: 'B' },
    ],
  }

  it('a set carries the value it replaces, and null for a field that was absent', () => {
    expect(setStep(doc, ['title'], 'Hi')).toEqual([
      { set: { path: ['title'], value: 'Hi', expect: 'Hello' } },
    ])
    expect(setStep(doc, ['subtitle'], 'New')).toEqual([
      { set: { path: ['subtitle'], value: 'New', expect: null } },
    ])
  })

  it('an emptied field is unset, and false is a value', () => {
    expect(setStep(doc, ['title'], '')).toEqual([{ unset: { path: ['title'], expect: 'Hello' } }])
    expect(setStep(doc, ['subtitle'], '')).toEqual([])
    expect(setStep(doc, ['featured'], false)).toEqual([
      { set: { path: ['featured'], value: false, expect: null } },
    ])
  })

  it('typing in one field folds into one step with the first expectation', () => {
    const typed: PatchStep[] = ['H', 'Hi', 'Hi!'].flatMap((value, i, all) =>
      setStep({ title: i === 0 ? 'Hello' : all[i - 1] }, ['title'], value),
    )
    expect(squashSteps(typed)).toEqual([{ set: { path: ['title'], value: 'Hi!', expect: 'Hello' } }])
    const other: PatchStep = { set: { path: ['slug'], value: 'x', expect: null } }
    expect(squashSteps([typed[0]!, other, typed[1]!])).toHaveLength(3)
  })

  it('folding keeps the meaning of the steps', () => {
    const steps: PatchStep[] = [
      ...setStep(doc, ['title'], 'One'),
      ...setStep({ ...doc, title: 'One' }, ['title'], ''),
      ...setStep(doc, ['blocks', { _key: 'a' }, 'text'], 'AA'),
    ]
    expect(applyPatchSteps(doc, squashSteps(steps))).toEqual(applyPatchSteps(doc, steps))
  })

  it('an inserted item gets a key the editor knows, and lands after the named item', () => {
    const [step] = insertStep(doc, ['blocks'], { text: 'C' }, 'a') as unknown as [
      { insert: { value: { _key: string }; after: string } },
    ]
    expect(step.insert.after).toBe('a')
    expect(step.insert.value._key).toMatch(/.+/)
    expect(applyPatchSteps(doc, [step as PatchStep]).blocks.map((b) => b.text)).toEqual(['A', 'C', 'B'])
  })

  it('moves by neighbour, and not past the ends', () => {
    expect(moveStep(doc, ['blocks'], 'b', -1)).toEqual([
      { move: { path: ['blocks'], key: 'b', before: 'a' } },
    ])
    expect(moveStep(doc, ['blocks'], 'a', -1)).toEqual([])
    expect(moveStep(doc, ['blocks'], 'b', 1)).toEqual([])
  })

  it('an item inserted before another lands in front of it', () => {
    const steps = insertStep(doc, ['blocks'], { text: 'C' }, undefined, 'a')
    expect(applyPatchSteps(doc, steps).blocks.map((b) => b.text)).toEqual(['C', 'A', 'B'])
  })

  it('a drag moves an item to any place, and to where it is is no step', () => {
    const three = { blocks: [...doc.blocks, { _key: 'c', text: 'C' }] }
    const order = (steps: PatchStep[]) => applyPatchSteps(three, steps).blocks.map((b) => b.text)
    expect(order(moveToStep(three, ['blocks'], 'a', 2))).toEqual(['B', 'C', 'A'])
    expect(order(moveToStep(three, ['blocks'], 'c', 0))).toEqual(['C', 'A', 'B'])
    expect(order(moveToStep(three, ['blocks'], 'a', 1))).toEqual(['B', 'A', 'C'])
    expect(moveToStep(three, ['blocks'], 'b', 1)).toEqual([])
    expect(moveToStep(three, ['blocks'], 'z', 0)).toEqual([])
  })

  it('a duplicate gets fresh keys at every depth', () => {
    const item = {
      _key: 'a',
      items: [
        { _key: 'x', n: 1 },
        { _key: 'y', n: 2 },
      ],
    }
    const copy = rekey(item)
    expect(copy.items.map((i) => i.n)).toEqual([1, 2])
    expect(copy.items.some((i) => i._key === 'x' || i._key === 'y')).toBe(false)
    expect(new Set(copy.items.map((i) => i._key)).size).toBe(2)
  })

  it('steps relative to a field are put under its path', () => {
    expect(prefixSteps(['body'], [{ remove: { path: [], key: 'k' } }])).toEqual([
      { remove: { path: ['body'], key: 'k' } },
    ])
  })
})

describe('issues', () => {
  const index = indexIssues([
    { path: ['title'], rule: 'required', level: 'complete', message: 'Required.' },
    { path: ['blocks', { _key: 'a' }, 'heading'], rule: 'required', level: 'complete', message: 'Required.' },
    { path: ['tags', 1], rule: 'type', level: 'structural', message: 'Not a string.' },
  ])

  it('are found by the input that owns the path', () => {
    expect(issuesAt(index, ['title'])).toHaveLength(1)
    expect(issuesAt(index, ['blocks'])).toHaveLength(0)
    expect(issuesAt(index, ['tags', '1'])).toHaveLength(1)
  })

  it('are counted for a collapsed block, and re-rooted for a form of its own', () => {
    expect(issuesUnder(index, ['blocks', { _key: 'a' }])).toBe(1)
    expect(issuesUnder(index, ['blocks', { _key: 'b' }])).toBe(0)
    expect([...issuesWithin(index, ['blocks', { _key: 'a' }]).keys()]).toEqual(['heading'])
  })
})

describe('labels', () => {
  it('are made from names', () => {
    expect(humanize('heroImage')).toBe('Hero image')
    expect(humanize('published_at')).toBe('Published at')
    expect(humanize('vandra.asset')).toBe('Asset')
  })

  it('a document is titled by its title field, in the default locale for a localised one', () => {
    const manifest: SchemaManifest = {
      manifestVersion: 1,
      locales: ['en', 'de'],
      defaultLocale: 'en',
      plugins: [],
      types: [
        {
          name: 'post',
          localized: false,
          singleton: false,
          fields: { slug: { kind: 'string' }, title: { kind: 'string' } },
        },
        {
          name: 'site',
          localized: false,
          singleton: true,
          fields: { name: { kind: 'string', localized: true } },
        },
      ],
    }
    expect(documentTitle(manifest, { _type: 'post', slug: 'a', title: 'A post' })).toBe('A post')
    expect(documentTitle(manifest, { _type: 'post', slug: 'a' })).toBe('Untitled')
    expect(documentTitle(manifest, { _type: 'site', name: { de: 'Seite', en: 'Site' } })).toBe('Site')
  })

  it('a singleton with no title field is titled by its type', () => {
    const manifest: SchemaManifest = {
      manifestVersion: 1,
      locales: [],
      plugins: [],
      types: [
        {
          name: 'siteStyle',
          localized: false,
          singleton: true,
          fields: { accent: { kind: 'string' }, radius: { kind: 'number' } },
        },
        { name: 'settings', localized: false, singleton: true, fields: { title: { kind: 'string' } } },
      ],
    }
    expect(documentTitle(manifest, { _type: 'siteStyle', accent: '#c00' })).toBe('Site style')
    expect(documentTitle(manifest, { _type: 'settings' })).toBe('Settings')
    expect(documentTitle(manifest, { _type: 'settings', title: 'Northfold' })).toBe('Northfold')
  })
})

describe('the rich text schema from the manifest', () => {
  it('lists what the field allows, with core defaults for what it leaves out', () => {
    const config = richTextConfig({ kind: 'richText', styles: ['h2'], decorators: ['strong'] })
    expect(config.styles).toEqual(['normal', 'h2'])
    expect(config.lists).toEqual(['bullet', 'number'])
    expect(config.decorators).toEqual(['strong'])
  })

  it('maps custom blocks and annotations with their fields', () => {
    const definition = toSchemaDefinition({
      kind: 'richText',
      annotations: { link: { kind: 'object', fields: { href: { kind: 'string' } } } },
      blocks: {
        callToAction: {
          kind: 'object',
          fields: { label: { kind: 'string' }, page: { kind: 'reference', to: ['page'] } },
        },
      },
    })
    expect(definition.annotations).toEqual([{ name: 'link', fields: [{ name: 'href', type: 'string' }] }])
    expect(definition.blockObjects).toEqual([
      {
        name: 'callToAction',
        fields: [
          { name: 'label', type: 'string' },
          { name: 'page', type: 'object' },
        ],
      },
    ])
  })

  it('refuses a field that is not rich text', () => {
    expect(() => toSchemaDefinition({ kind: 'string' })).toThrow(TypeError)
  })
})
