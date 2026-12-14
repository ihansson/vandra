import { applyAll, diffMatchPatch, type Patch } from '@portabletext/patches'
import type { PortableText } from '@vandra/core'
import { applyPatchSteps } from '@vandra/core'
import { describe, expect, it } from 'vitest'
import { article, diffBlocks, fromEditorPatches } from '../src/index.js'

type Keyed = { _key: string; [k: string]: unknown }

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32
    return seed / 2 ** 32
  }
}

const check = (before: PortableText, patches: Patch[]) => {
  const steps = fromEditorPatches(before, patches)
  expect(
    applyPatchSteps(
      { body: before },
      steps.map((s) => prefix(s)),
    ),
  ).toEqual({ body: applyAll(before, patches) })
  return steps
}
const prefix = (s: ReturnType<typeof fromEditorPatches>[number]) =>
  JSON.parse(
    JSON.stringify(s)
      .replace(/"path":\[/g, '"path":["body",')
      .replace(/"path":\["body",\]/g, '"path":["body"]'),
  )

describe('diffBlocks', () => {
  it('reproduces the target from random removes, inserts, edits and reorders', () => {
    const rand = rng(42)
    for (let run = 0; run < 2000; run++) {
      const n = Math.floor(rand() * 8)
      const before: Keyed[] = Array.from({ length: n }, (_, i) => ({ _key: `b${i}`, text: `t${i}` }))
      let after = before
        .filter(() => rand() > 0.25)
        .map((b) => (rand() > 0.7 ? { ...b, text: `${b.text}!` } : b))
      after = after.sort(() => (rand() > 0.8 ? rand() - 0.5 : 0))
      const inserts = Math.floor(rand() * 3)
      for (let i = 0; i < inserts; i++)
        after.splice(Math.floor(rand() * (after.length + 1)), 0, { _key: `n${i}`, text: 'new' })
      const steps = diffBlocks(['body'], before, after)
      expect(applyPatchSteps({ body: before }, steps)).toEqual({ body: after })
      // No more steps than blocks touched.
      expect(steps.length).toBeLessThanOrEqual(before.length + after.length)
    }
  })
})

describe('fromEditorPatches', () => {
  it('typing becomes a set of the span text with expect', () => {
    const steps = check(article, [
      diffMatchPatch('Pricing', 'Pricing plans', [{ _key: 'k1' }, 'children', { _key: 's1' }, 'text']),
    ])
    expect(steps).toEqual([
      {
        set: {
          path: [{ _key: 'k1' }, 'children', { _key: 's1' }, 'text'],
          value: 'Pricing plans',
          expect: 'Pricing',
        },
      },
    ])
  })

  it('pressing enter becomes keyed inserts', () => {
    const newBlock = {
      _type: 'block',
      _key: 'x1',
      style: 'normal',
      markDefs: [],
      children: [{ _type: 'span', _key: 'x2', text: '', marks: [] }],
    }
    const steps = check(article, [
      { type: 'insert', path: [{ _key: 'k1' }], position: 'after', items: [newBlock] },
    ])
    expect(steps).toEqual([{ insert: { path: [], value: newBlock, after: 'k1' } }])
  })

  it('index paths are resolved to keys, and unsetting an item is a remove', () => {
    const steps = check(article, [
      { type: 'unset', path: [2] },
      { type: 'set', path: [0, 'style'], value: 'h3' },
    ])
    expect(steps).toEqual([
      { remove: { path: [], key: 'k3' } },
      { set: { path: [{ _key: 'k1' }, 'style'], value: 'h3', expect: 'h2' } },
    ])
  })

  it('the first keystroke in an empty field works', () => {
    const block = {
      _type: 'block',
      _key: 'a',
      style: 'normal',
      markDefs: [],
      children: [{ _type: 'span', _key: 'b', text: 'H', marks: [] }],
    }
    const steps = fromEditorPatches(undefined, [
      { type: 'setIfMissing', path: [], value: [] },
      { type: 'insert', path: [0], position: 'before', items: [block] },
    ])
    expect(applyPatchSteps({ body: [] }, steps.map(prefix))).toEqual({ body: [block] })
  })
})

describe('fromEditorPatches on recorded browser sessions', () => {
  it('merging two blocks re-keys a span, and undo puts it back', () => {
    // Recorded from the prototype: Backspace at the start of "Cancel any
    // time" (twice: the first press ends the list item), then undo. Both
    // blocks had a span keyed `s1`, so the editor re-keys one on merge.
    const before = article.slice(3, 5)
    const merge: Patch[] = [
      { type: 'unset', path: [{ _key: 'k5' }, 'listItem'] },
      { type: 'unset', path: [{ _key: 'k5' }, 'level'] },
      { type: 'set', path: [{ _key: 'k5' }, 'children', { _key: 's1' }, '_key'], value: '83b53f7a8bb0' },
      { type: 'unset', path: [{ _key: 'k5' }] },
      {
        type: 'insert',
        path: [{ _key: 'k4' }, 'children', { _key: 's1' }],
        position: 'after',
        items: [{ _type: 'span', _key: '83b53f7a8bb0', text: 'Cancel any time', marks: [] }],
      },
      diffMatchPatch('No card needed', 'No card neededCancel any time', [
        { _key: 'k4' },
        'children',
        { _key: 's1' },
        'text',
      ]),
      { type: 'unset', path: [{ _key: 'k4' }, 'children', { _key: '83b53f7a8bb0' }] },
    ]
    const merged = applyAll(before, merge)
    check(before, merge)
    const undo: Patch[] = [
      diffMatchPatch('No card neededCancel any time', 'No card needed', [
        { _key: 'k4' },
        'children',
        { _key: 's1' },
        'text',
      ]),
      {
        type: 'insert',
        path: [{ _key: 'k4' }],
        position: 'after',
        items: [
          {
            _type: 'block',
            _key: 'k5',
            style: 'normal',
            markDefs: [],
            children: [{ _type: 'span', _key: '83b53f7a8bb0', text: 'Cancel any time', marks: [] }],
          },
        ],
      },
      { type: 'set', path: [{ _key: 'k5' }, 'children', { _key: '83b53f7a8bb0' }, '_key'], value: 's1' },
    ]
    check(merged, undo)
  })
})
