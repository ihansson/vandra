import {
  type Actor,
  createCore,
  type Doc,
  defineSchema,
  defineType,
  f,
  validateDocument,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { colour, FIELD_TYPES, seo, slug, url } from '../src/index.js'

const page = defineType({
  name: 'page',
  fields: {
    title: f.string().required(),
    slug: slug({ source: 'title' }).required().unique(),
    accent: colour({ presets: ['#1f5fd0', '#e4572e'] }),
    overlay: colour({ alpha: true }),
    link: url({ relative: true }),
    seo: seo(),
  },
})
const schema = defineSchema({ types: [page] })
const editor: Actor = { id: 'test:editor', kind: 'person', claims: {} }

const issues = async (doc: Record<string, unknown>) =>
  (
    await validateDocument(schema, { _id: 'p', _type: 'page', title: 'T', ...doc }, { level: 'complete' })
  ).issues.map((issue) => ({ path: issue.path, rule: issue.rule }))

describe('field types', () => {
  it('infer as the core fields they are built from', () => {
    type Page = Doc<typeof schema, 'page'>
    expectTypeOf<Page['slug']>().toEqualTypeOf<string>()
    expectTypeOf<Page['accent']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<NonNullable<Page['seo']>['title']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<NonNullable<Page['seo']>['noIndex']>().toEqualTypeOf<boolean | undefined>()
  })

  it('carry their type names and hints into the manifest', () => {
    const fields = schema.toJSON().types[0]!.fields
    expect(fields.slug).toMatchObject({
      kind: 'string',
      typeName: FIELD_TYPES.slug,
      required: true,
      unique: {},
      customValidation: true,
      studio: { source: 'title', maxLength: 96, segments: false },
    })
    expect(fields.accent).toMatchObject({
      typeName: 'fields.colour',
      studio: { alpha: false, presets: ['#1f5fd0', '#e4572e'] },
    })
    expect(fields.link).toMatchObject({
      typeName: 'fields.url',
      studio: { relative: true, schemes: ['https', 'http'] },
    })
    expect(fields.seo).toMatchObject({ kind: 'object', typeName: 'fields.seo' })
    expect(fields.seo!.fields).toMatchObject({
      title: { typeName: 'fields.seoText', studio: { length: 60 } },
      description: { typeName: 'fields.seoText', studio: { length: 160, multiline: true } },
      image: { kind: 'asset', accept: 'image/*' },
      canonical: { typeName: 'fields.url' },
      noIndex: { kind: 'boolean' },
    })
    expect(fields.slug!.description).toMatch(/hello-world/)
  })

  it('let a description be replaced', () => {
    expect(slug({ description: 'Mine.' }).def.description).toBe('Mine.')
    expect(slug().describe('Later.').def.typeName).toBe('fields.slug')
  })

  it('refuse a preset that is not a stored colour', () => {
    expect(() => colour({ presets: ['red'] })).toThrow(/red/)
    expect(() => colour({ presets: ['#11223344'] })).toThrow()
    expect(() => colour({ alpha: true, presets: ['#11223344'] })).not.toThrow()
  })

  it('validate at the complete level', async () => {
    expect(
      await issues({
        slug: 'hello',
        accent: '#1f5fd0',
        overlay: '#00000080',
        link: '/about',
        seo: { title: 'x'.repeat(200), canonical: 'https://example.com/a' },
      }),
    ).toEqual([])
    expect(
      await issues({
        slug: 'Hello World',
        accent: 'blue',
        overlay: '#000',
        link: 'javascript:alert(1)',
        seo: { canonical: '/relative' },
      }),
    ).toEqual([
      { path: ['slug'], rule: 'custom' },
      { path: ['accent'], rule: 'custom' },
      { path: ['overlay'], rule: 'custom' },
      { path: ['link'], rule: 'custom' },
      { path: ['seo', 'canonical'], rule: 'custom' },
    ])
  })

  it('keep a draft with a bad value and refuse to publish it', async () => {
    const core = createCore({ schema, store: memoryStore() })
    const call = ((name: string, input: unknown) =>
      core.call(name, input, { actor: editor })) as typeof core.call
    const made = await call('documents.create', {
      type: 'page',
      id: 'about',
      document: { title: 'About', slug: 'About Us', accent: '#ABCDEF' },
    })
    expect(made.incomplete).toBe(true)
    await expect(call('documents.publish', { documents: [{ id: 'about' }] })).rejects.toMatchObject({
      code: 'validation',
    })
    await call('documents.patch', {
      id: 'about',
      patch: [
        { set: { path: ['slug'], value: 'about-us' } },
        { set: { path: ['accent'], value: '#abcdef' } },
      ],
    })
    await call('documents.publish', { documents: [{ id: 'about' }] })
    expect(
      await core.call('documents.query', {
        from: 'page',
        where: { slug: 'about-us' },
        select: { accent: true },
      }),
    ).toEqual({ items: [{ accent: '#abcdef' }] })
  })
})

describe('descriptions', () => {
  it('say what a URL field takes', () => {
    expect(url().def.description).toBe('A full address, such as https://example.com.')
    expect(url({ relative: true }).def.description).toMatch(/or a path on this site such as \/pricing\.$/)
    expect(url({ schemes: ['mailto', 'https'] }).def.description).toBe(
      'A full address starting with mailto: or https:.',
    )
    expect(seo().def.studio).toEqual({ title: 'SEO' })
  })
})
