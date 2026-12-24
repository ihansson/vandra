import type { FieldManifest, TypeManifest, ValidationIssue } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { indexIssues } from '../src/model.js'
import { formSections } from '../src/ui/DocumentEditor.js'
import { fieldWidth, pairHalves } from '../src/ui/fields.js'
import { frame } from '../src/ui/pickers.js'

const field = (kind: string, extra: Partial<FieldManifest> = {}) => ({ kind, ...extra }) as FieldManifest

describe('form sections', () => {
  const fields = {
    title: field('string'),
    body: field('richText'),
    status: field('enum'),
    notes: field('string'),
  }
  const type = (studio?: TypeManifest['studio']) =>
    ({
      name: 'post',
      fields,
      localized: false,
      singleton: false,
      ...(studio ? { studio } : {}),
    }) as TypeManifest

  it('is one untitled section without groups', () => {
    expect(formSections(type(), fields, new Map())).toEqual([
      { name: 'ungrouped', fields: ['title', 'body', 'status', 'notes'], problems: 0 },
    ])
  })

  it('follows the groups in order, puts the rest last and counts problems per section', () => {
    const issues = indexIssues([
      { path: ['status'], message: 'Required', rule: 'required' },
      { path: ['title'], message: 'Too long', rule: 'max' },
    ] as ValidationIssue[])
    const sections = formSections(
      type({
        groups: [
          { name: 'details', fields: ['status'], description: 'When' },
          { name: 'content', title: 'Writing', fields: ['body', 'title'] },
          { name: 'empty', fields: [] },
        ],
      }),
      fields,
      issues,
    )
    expect(sections).toEqual([
      { name: 'details', title: 'Details', description: 'When', fields: ['status'], problems: 1 },
      { name: 'content', title: 'Writing', fields: ['body', 'title'], problems: 1 },
      { name: 'ungrouped', title: 'Other', fields: ['notes'], problems: 0 },
    ])
  })
})

describe('field widths', () => {
  it('puts short kinds two to a row unless a hint says otherwise', () => {
    expect(fieldWidth(field('number'))).toBe('half')
    expect(fieldWidth(field('enum'))).toBe('half')
    expect(fieldWidth(field('string'))).toBe('full')
    expect(fieldWidth(field('string', { studio: { width: 'half' } }))).toBe('half')
    expect(fieldWidth(field('date', { studio: { width: 'full' } }))).toBe('full')
    expect(fieldWidth(field('boolean', { localized: true }))).toBe('full')
  })

  it('pairs short fields, and a short field with no partner takes the row', () => {
    // Status and Featured pair; Published at, before a full field, has no partner.
    expect(pairHalves([true, true, true, false])).toEqual(['half', 'half', 'full', 'full'])
    expect(pairHalves([true, false, true, true])).toEqual(['full', 'full', 'half', 'half'])
    expect(pairHalves([true, true, true, true])).toEqual(['half', 'half', 'half', 'half'])
    expect(pairHalves([true])).toEqual(['full'])
  })
})

describe('framing an image for a preview', () => {
  const image = { width: 400, height: 200 }
  const none = { top: 0, bottom: 0, left: 0, right: 0 }

  it('fills the box and centres on the focus point as far as the image allows', () => {
    // A square box shows 200 × 200 of the image: around x = 0.5 that starts at 100 px.
    expect(frame(image, 1, none, { x: 0.5, y: 0.5 })).toEqual({ width: 2, height: 1, left: -0.5, top: -0 })
    // At the far left it cannot go past the edge.
    expect(frame(image, 1, none, { x: 0, y: 0.5 }).left).toBeCloseTo(0)
    expect(frame(image, 1, none, { x: 1, y: 0.5 }).left).toBeCloseTo(-1)
  })

  it('stays inside the crop', () => {
    const crop = { top: 0, bottom: 0, left: 0.5, right: 0 }
    // What is left is 200 × 200, so a square box shows exactly that, whatever the focus point.
    const at = frame(image, 1, crop, { x: 0.1, y: 0.5 })
    expect(at.width).toBeCloseTo(2)
    expect(at.left).toBeCloseTo(-1)
  })
})
