import { describe, expect, it } from 'vitest'
import {
  type AnyField,
  type Condition,
  defineSchema,
  defineType,
  f,
  matchesCondition,
  type StandardSchemaV1,
  VandraError,
  validateDocument,
} from '../src/index.js'
import { failure, setup } from './operations/helpers.js'

function maxLength(n: number, message: string): StandardSchemaV1<string> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) =>
        typeof value === 'string' && value.length > n
          ? { issues: [{ message }] }
          : { value: value as string },
    },
  }
}

const page = defineType({
  name: 'page',
  fields: {
    title: f.string().required(),
    linkKind: f.enum(['none', 'internal', 'external']).default('none'),
    linkUrl: f
      .string()
      .hidden({ linkKind: { ne: 'external' } })
      .requiredWhen({ linkKind: 'external' }),
    legacyId: f.string().readOnly(),
    reviewedBy: f.string().readOnly({ $role: { nin: ['admin', 'editor'] } }),
    seoTitle: f.string().warn(maxLength(60, 'Search engines cut titles after 60 characters.')),
    sections: f.array(
      f.union({
        cta: f.object({
          label: f.string(),
          url: f.string().requiredWhen({ label: { exists: true } }),
          note: f.string().hidden({ $document: { linkKind: 'none' } }),
        }),
      }),
    ),
  },
  studio: {
    groups: [{ name: 'seo', title: 'Search', fields: ['seoTitle'], collapsed: true }],
  },
})
const person = defineType({ name: 'person', fields: { name: f.string() }, studio: { hidden: true } })
const audit = defineType({
  name: 'audit',
  fields: { note: f.string() },
  studio: { hidden: { $role: { nin: ['admin'] } } },
})

const schema = defineSchema({
  types: [page, person, audit],
  studio: { typeGroups: [{ name: 'people', title: 'People', types: ['person', 'audit'], collapsed: true }] },
})

const base = { _id: 'p', _type: 'page', title: 'Home' }

describe('matchesCondition', () => {
  const values = { kind: 'external', count: 3, tags: ['a', 'b'], seo: { title: 'Hi' } }
  const cases: Array<[Condition, boolean]> = [
    [{ kind: 'external' }, true],
    [{ kind: { ne: 'external' } }, false],
    [{ missing: { ne: 'x' } }, true],
    [{ missing: { exists: false } }, true],
    [{ count: { gt: 2, lte: 3 } }, true],
    [{ count: { lt: 'x' } as never }, false],
    [{ kind: { in: ['internal', 'external'] } }, true],
    [{ kind: { nin: ['external'] } }, false],
    [{ tags: { contains: 'b' } }, true],
    [{ kind: { startsWith: 'ext', contains: 'ern' } }, true],
    [{ seo: { title: 'Hi' } }, true],
    [{ seo: { title: { ne: 'Hi' } } }, false],
    [{ $or: [{ kind: 'internal' }, { count: 3 }] }, true],
    [{ $and: [{ kind: 'external' }, { count: 4 }] }, false],
    [{ $not: { kind: 'internal' } }, true],
    [{ $role: 'admin' }, true],
    [{ $role: { nin: ['admin'] } }, false],
    [{ $role: { in: ['editor', 'admin'] } }, true],
    [{ $document: { top: true } }, true],
  ]
  it.each(cases)('%j is %s', (condition, expected) => {
    expect(matchesCondition(condition, { values, document: { top: true }, roles: ['admin'] })).toBe(expected)
  })

  it('reads no roles and empty values when left out', () => {
    expect(matchesCondition({ $role: 'admin' }, { values: undefined })).toBe(false)
    expect(matchesCondition({ a: { exists: false } }, { values: undefined })).toBe(true)
    expect(matchesCondition({ $document: { a: 1 } }, { values: { a: 1 } })).toBe(true)
  })
})

describe('defineType checks conditions', () => {
  const bad = (fields: Record<string, AnyField>, pattern: RegExp) => {
    const error = (() => {
      try {
        defineType({
          name: 'x',
          fields: { kind: f.enum(['a', 'b']), when: f.datetime(), tags: f.array(f.string()), ...fields },
        })
      } catch (e) {
        return e
      }
    })()
    expect(error).toBeInstanceOf(VandraError)
    expect((error as VandraError).message).toMatch(pattern)
  }

  it('refuses a name that is not beside the field', () => {
    bad({ a: f.string().hidden({ nope: 'x' }) }, /names "nope", which is not a field beside it/)
  })
  it('refuses an operator that does not fit the field', () => {
    bad({ a: f.string().hidden({ kind: { gt: 'a' } }) }, /"gt" cannot be used on "kind", a enum field/)
    bad({ a: f.string().hidden({ kind: 'c' }) }, /expects one of: a, b/)
    bad({ a: f.string().hidden({ when: '2026-01-01' }) }, /UTC datetime/)
    bad({ a: f.string().hidden({ tags: { eq: 'x' } }) }, /"eq" cannot be used on "tags"/)
    bad({ a: f.string().hidden({ kind: { exists: 'yes' } as never }) }, /takes true or false/)
  })
  it('refuses unknown keywords and $role in requiredWhen', () => {
    bad({ a: f.string().hidden({ $nope: 1 } as never) }, /not a condition keyword/)
    bad({ a: f.string().requiredWhen({ $role: 'admin' }) }, /cannot test roles/)
    bad({ a: f.string().requiredWhen({ $or: [{ $role: 'admin' }] }) }, /cannot test roles/)
    bad({ a: f.string().readOnly({ $role: { any: ['x'] } } as never) }, /takes a role name/)
  })
  it('refuses required and hidden, and required with requiredWhen', () => {
    bad({ a: f.string().required().hidden() }, /cannot be hidden/)
    bad({ a: f.string().hidden({ kind: 'a' }).required() }, /cannot be hidden/)
    bad({ a: f.string().required().requiredWhen({ kind: 'a' }) }, /required\(\) and requiredWhen\(\)/)
  })
  it('refuses a condition on a localised field', () => {
    expect(() =>
      defineType({
        name: 'x',
        fields: { t: f.string().localized(), a: f.string().hidden({ t: { exists: true } }) },
      }),
    ).toThrow(/localised/)
  })
  it('checks nested fields against their own siblings and $document against the top', () => {
    expect(() =>
      defineType({
        name: 'x',
        fields: { o: f.object({ a: f.string(), b: f.string().hidden({ title: 'x' }) }) },
      }),
    ).toThrow(/field "o.b"/)
    expect(() =>
      defineType({
        name: 'x',
        fields: { title: f.string(), o: f.object({ b: f.string().hidden({ $document: { title: 'x' } }) }) },
      }),
    ).not.toThrow()
  })
  it('lets a type be hidden by role only', () => {
    expect(() =>
      defineType({ name: 'x', fields: { a: f.string() }, studio: { hidden: { a: 'x' } } }),
    ).toThrow(/can only test "\$role"/)
  })
  it('checks collapsed on field groups', () => {
    expect(() =>
      defineType({
        name: 'x',
        fields: { a: f.string() },
        studio: { groups: [{ name: 'g', fields: ['a'], collapsed: 'yes' as never }] },
      }),
    ).toThrow(/collapsed/)
  })
})

describe('type groups', () => {
  it('are kept on the schema and in the manifest', () => {
    expect(schema.studio?.typeGroups?.[0]?.types).toEqual(['person', 'audit'])
    const manifest = schema.toJSON()
    expect(manifest.studio).toEqual({
      typeGroups: [{ name: 'people', title: 'People', types: ['person', 'audit'], collapsed: true }],
    })
    expect(manifest.manifestVersion).toBe(1)
    expect(defineSchema({ types: [person] }).toJSON()).not.toHaveProperty('studio')
  })
  it('refuse unknown types and a type in two groups', () => {
    expect(() =>
      defineSchema({ types: [person], studio: { typeGroups: [{ name: 'a', types: ['nope'] }] } }),
    ).toThrow(/"nope", which is not a type/)
    expect(() =>
      defineSchema({
        types: [person],
        studio: {
          typeGroups: [
            { name: 'a', types: ['person'] },
            { name: 'b', types: ['person'] },
          ],
        },
      }),
    ).toThrow(/in both "a" and "b"/)
  })
})

describe('the manifest', () => {
  it('carries hidden, readOnly, requiredWhen and customWarnings', () => {
    const fields = schema.toJSON().types.find((t) => t.name === 'page')!.fields
    expect(fields.linkUrl).toMatchObject({
      studio: { hidden: { linkKind: { ne: 'external' } } },
      requiredWhen: { linkKind: 'external' },
    })
    expect(fields.linkUrl).not.toHaveProperty('required')
    expect(fields.legacyId!.studio).toEqual({ readOnly: true })
    expect(fields.seoTitle).toMatchObject({ customWarnings: true })
    expect(fields.seoTitle).not.toHaveProperty('customValidation')
  })
})

describe('validation', () => {
  it('requires a requiredWhen field only while its condition holds, at the complete level', async () => {
    const none = await validateDocument(schema, { ...base, linkKind: 'none' }, { level: 'complete' })
    expect(none.ok).toBe(true)
    const external = await validateDocument(schema, { ...base, linkKind: 'external' }, { level: 'complete' })
    expect(external.issues).toMatchObject([{ path: ['linkUrl'], rule: 'required', level: 'complete' }])
    const draft = await validateDocument(schema, { ...base, linkKind: 'external' }, { level: 'structural' })
    expect(draft.ok).toBe(true)
  })

  it('reads siblings inside array items', async () => {
    const result = await validateDocument(
      schema,
      {
        ...base,
        sections: [
          { _key: 'a', _type: 'cta', label: 'Go' },
          { _key: 'b', _type: 'cta' },
        ],
      },
      { level: 'complete' },
    )
    expect(result.issues).toMatchObject([{ path: ['sections', { _key: 'a' }, 'url'], rule: 'required' }])
  })

  it('reports warnings apart from issues, at the complete level only', async () => {
    const long = 'x'.repeat(61)
    const result = await validateDocument(schema, { ...base, seoTitle: long }, { level: 'complete' })
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.warnings).toEqual([
      {
        path: ['seoTitle'],
        rule: 'custom',
        level: 'complete',
        message: 'Search engines cut titles after 60 characters.',
      },
    ])
    const structural = await validateDocument(schema, { ...base, seoTitle: long }, { level: 'structural' })
    expect(structural.warnings).toEqual([])
  })

  it('never clears a hidden value', async () => {
    const result = await validateDocument(
      schema,
      { ...base, linkKind: 'none', linkUrl: 'https://example.com' },
      { level: 'complete' },
    )
    expect(result.ok).toBe(true)
  })
})

describe('operations', () => {
  const ops = () => setup({ config: { schema } as never })
  const long = 'x'.repeat(61)

  it('return warnings from create, patch, validate and publish, and never block on them', async () => {
    const { ed } = ops()
    const created = await ed.call('documents.create', {
      type: 'page',
      id: 'home',
      document: { title: 'Home', seoTitle: long },
    })
    expect(created).toMatchObject({ incomplete: false, issues: [], warnings: [{ path: ['seoTitle'] }] })

    const patched = await ed.call('documents.patch', {
      id: 'home',
      patch: [{ set: { path: ['title'], value: 'Start' } }],
    })
    expect(patched).toMatchObject({ warnings: [{ path: ['seoTitle'] }] })

    const many = (await ed.call('documents.patchMany', {
      patches: [{ id: 'home', patch: [{ set: { path: ['title'], value: 'Again' } }] }],
    })) as { results: Array<{ warnings?: unknown[] }> }
    expect(many.results[0]!.warnings).toHaveLength(1)

    const checked = await ed.call('documents.validate', {
      document: { type: 'page', document: { title: 'A', seoTitle: long } },
    })
    expect(checked).toMatchObject({ ok: true, publishable: true, warnings: [{ path: ['seoTitle'] }] })

    const published = await ed.call('documents.publish', { documents: [{ id: 'home' }] })
    expect(published).toMatchObject({
      published: [{ id: 'home' }],
      warnings: [{ id: 'home', path: ['seoTitle'], rule: 'custom' }],
    })
  })

  it('refuse to publish while a requiredWhen field is missing', async () => {
    const { ed } = ops()
    const created = await ed.call('documents.create', {
      type: 'page',
      id: 'link',
      document: { title: 'Link', linkKind: 'external' },
    })
    expect(created).toMatchObject({ incomplete: true, issues: [{ path: ['linkUrl'], rule: 'required' }] })
    const error = await failure(ed.call('documents.publish', { documents: [{ id: 'link' }] }))
    expect(error.code).toBe('validation')
  })
})
