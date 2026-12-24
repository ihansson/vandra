import { defineSchema, defineType, f, type StandardSchemaV1 } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { fieldState, hasWarnings, typeSections, typeShown } from '../src/conditions.js'

const short: StandardSchemaV1<string> = {
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value: value as string }) },
}

const page = defineType({
  name: 'page',
  fields: {
    linkKind: f.enum(['none', 'external']),
    linkUrl: f
      .string()
      .hidden({ linkKind: { ne: 'external' } })
      .requiredWhen({ linkKind: 'external' }),
    reviewedBy: f.string().readOnly({ $role: { nin: ['admin'] } }),
    blocks: f.array(f.object({ note: f.string().warn(short) })),
  },
})
const person = defineType({ name: 'person', fields: { name: f.string() } })
const audit = defineType({ name: 'audit', fields: {}, studio: { hidden: { $role: { nin: ['admin'] } } } })
const secret = defineType({ name: 'secret', fields: {}, studio: { hidden: true } })
const manifest = defineSchema({
  types: [page, person, audit, secret],
  studio: { typeGroups: [{ name: 'people', title: 'People', types: ['person', 'audit'], collapsed: true }] },
}).toJSON()
const fields = manifest.types.find((type) => type.name === 'page')!.fields

describe('fieldState', () => {
  it('hides, locks and requires by the values beside the field and the roles', () => {
    const none = { values: { linkKind: 'none' }, document: {}, roles: [] }
    expect(fieldState(fields.linkUrl!, none)).toEqual({ hidden: true, readOnly: false, required: false })
    const external = { values: { linkKind: 'external' }, document: {}, roles: [] }
    expect(fieldState(fields.linkUrl!, external)).toEqual({ hidden: false, readOnly: false, required: true })
    expect(fieldState(fields.reviewedBy!, none).readOnly).toBe(true)
    expect(fieldState(fields.reviewedBy!, { ...none, roles: ['admin'] }).readOnly).toBe(false)
  })
})

describe('the type list', () => {
  it('leaves out hidden types and groups the rest', () => {
    const shown = (roles: string[]) => manifest.types.filter((type) => typeShown(type, roles))
    expect(shown([]).map((type) => type.name)).toEqual(['page', 'person', 'vandra.asset'])
    expect(shown(['admin']).map((type) => type.name)).toEqual(['page', 'person', 'audit', 'vandra.asset'])
    const sections = typeSections(manifest, shown(['admin']))
    expect(sections.map((s) => [s.name, s.collapsed, s.types.map((t) => t.name)])).toEqual([
      ['people', true, ['person', 'audit']],
      [undefined, false, ['page', 'vandra.asset']],
    ])
  })
})

it('finds warnings at any depth', () => {
  expect(hasWarnings(fields)).toBe(true)
  expect(hasWarnings(manifest.types.find((type) => type.name === 'person')!.fields)).toBe(false)
})
