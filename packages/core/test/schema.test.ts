import { describe, expect, it } from 'vitest'
import {
  defineFieldType,
  defineSchema,
  defineSchemaPlugin,
  defineType,
  f,
  VandraError,
} from '../src/index.js'
import { schema } from './fixtures/schema.js'

const invalid = (fn: () => unknown, pattern: RegExp) => {
  let error: unknown
  try {
    fn()
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(VandraError)
  expect((error as VandraError).code).toBe('invalid_schema')
  expect((error as VandraError).message).toMatch(pattern)
}

describe('field builders', () => {
  it('are immutable: modifiers return new fields', () => {
    const base = f.string()
    const required = base.required().max(10).unique()
    expect(base.def).toMatchObject({ required: false })
    expect(base.def.max).toBeUndefined()
    expect(required.def).toMatchObject({ kind: 'string', required: true, max: 10, unique: {} })
  })

  it('record what each kind needs', () => {
    expect(f.enum(['a', 'b']).def.values).toEqual(['a', 'b'])
    expect(f.reference('person').def.to).toEqual(['person'])
    expect(f.reference(['person', 'organisation']).weak().def).toMatchObject({
      to: ['person', 'organisation'],
      weak: true,
    })
    expect(f.array(f.string()).min(1).def).toMatchObject({ kind: 'array', min: 1 })
    expect(f.asset({ accept: 'image/*', fields: { caption: f.string() } }).def).toMatchObject({
      accept: 'image/*',
    })
    expect(f.string({ description: 'Shown in the browser tab.' }).def.description).toBe(
      'Shown in the browser tab.',
    )
    expect(f.string().unique({ scope: ['section'] }).def.unique).toEqual({ scope: ['section'] })
    expect(defineFieldType('seo.group', f.object({ title: f.string() })).def.typeName).toBe('seo.group')
  })

  it('reject reserved and malformed names', () => {
    invalid(() => f.object({ _secret: f.string() }), /reserved for system fields/)
    invalid(() => f.object({ $ref: f.string() }), /reserved for the query form/)
    invalid(() => f.object({ 'my-field': f.string() }), /not a valid name/)
    invalid(() => f.asset({ fields: { alt: f.string() } }), /built-in per-use field/)
    invalid(() => f.union({}), /at least one member/)
    invalid(() => f.union({ hero: f.string() as never }), /must be defined with f.object/)
    invalid(() => f.array(f.array(f.string()) as never), /arrays of arrays/)
    invalid(() => f.richText({ blocks: { block: f.object({}) } }), /reserved by Portable Text/)
    invalid(() => f.enum(['a', 'a']), /unique/)
  })
})

describe('defineType', () => {
  it('rejects bad names and double localisation', () => {
    invalid(() => defineType({ name: 'my type', fields: {} }), /not a valid type name/)
    invalid(() => defineType({ name: 'post', fields: { _id: f.string() } }), /reserved/)
    invalid(
      () => defineType({ name: 'post', localized: true, fields: { title: f.string().localized() } }),
      /already localised per document/,
    )
  })
})

describe('defineSchema', () => {
  it('indexes types by name and adds the asset type', () => {
    expect(Object.keys(schema.types)).toEqual([
      'person',
      'organisation',
      'post',
      'page',
      'settings',
      'homepage',
      'seo.redirect',
      'vandra.asset',
    ])
    expect(schema.locales).toEqual(['en', 'de', 'fr'])
    expect(schema.defaultLocale).toBe('en')
    expect(Object.keys(schema.types['vandra.asset'].fields)).toContain('credit')
    expect(schema.types.post.localized).toBe(true)
    expect(schema.types.settings.singleton).toBe(true)
  })

  it('defaults the default locale to the first one', () => {
    expect(defineSchema({ locales: ['de', 'en'], types: [] }).defaultLocale).toBe('de')
    expect(defineSchema({ types: [] }).defaultLocale).toBeUndefined()
  })

  it('rejects a reference to a type that does not exist, at any depth', () => {
    invalid(
      () =>
        defineSchema({ types: [defineType({ name: 'post', fields: { author: f.reference('person') } })] }),
      /field "author" references the type "person", which is not in the schema/,
    )
    invalid(
      () =>
        defineSchema({
          types: [
            defineType({
              name: 'post',
              fields: {
                body: f.richText({ blocks: { cta: f.object({ page: f.reference('page') }) } }),
              },
            }),
          ],
        }),
      /references the type "page"/,
    )
    invalid(
      () =>
        defineSchema({
          types: [
            defineType({
              name: 'post',
              fields: {
                blocks: f.array(f.union({ team: f.object({ members: f.array(f.reference('person')) }) })),
              },
            }),
          ],
        }),
      /references the type "person"/,
    )
  })

  it('rejects localisation without locales and a bad default locale', () => {
    invalid(
      () => defineSchema({ types: [defineType({ name: 'post', localized: true, fields: {} })] }),
      /declares no locales/,
    )
    invalid(
      () =>
        defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string().localized() } })] }),
      /declares no locales/,
    )
    invalid(
      () => defineSchema({ locales: ['en'], defaultLocale: 'de' as 'en', types: [] }),
      /not one of the locales/,
    )
    invalid(() => defineSchema({ locales: ['not a locale'], types: [] }), /not a valid locale/)
  })

  it('rejects duplicate, reserved and case-colliding type names', () => {
    const post = defineType({ name: 'post', fields: {} })
    invalid(() => defineSchema({ types: [post, post] }), /defined twice/)
    invalid(
      () => defineSchema({ types: [post, defineType({ name: 'Post', fields: {} })] }),
      /differ only by case/,
    )
    invalid(
      () => defineSchema({ types: [defineType({ name: 'vandra.thing', fields: {} })] }),
      /belong to core/,
    )
    const plugin = defineSchemaPlugin({ name: 'seo', prefix: 'seo' })
    invalid(
      () => defineSchema({ types: [defineType({ name: 'seo.mine', fields: {} })], plugins: [plugin] }),
      /reserved by the plugin "seo"/,
    )
    invalid(
      () =>
        defineSchemaPlugin({
          name: 'seo',
          prefix: 'seo',
          types: [defineType({ name: 'redirect', fields: {} })],
        }),
      /must start with the plugin's prefix/,
    )
    invalid(() => defineSchema({ types: [], assetFields: { alt: f.string() } }), /built-in asset field/)
  })

  it('rejects a unique scope that names a missing field', () => {
    invalid(
      () =>
        defineSchema({
          types: [defineType({ name: 'post', fields: { slug: f.string().unique({ scope: ['section'] }) } })],
        }),
      /unique scope names "section"/,
    )
  })
})

describe('the manifest', () => {
  const manifest = schema.toJSON()

  it('is plain JSON', () => {
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest)
  })

  it('describes types, fields and constraints', () => {
    expect(manifest).toMatchObject({ manifestVersion: 1, locales: ['en', 'de', 'fr'], defaultLocale: 'en' })
    expect(manifest.plugins).toEqual([{ name: 'seo', prefix: 'seo' }])
    const post = manifest.types.find((type) => type.name === 'post')!
    expect(post).toMatchObject({ localized: true, singleton: false, description: 'A blog article.' })
    expect(post.fields.title).toEqual({ kind: 'string', required: true, max: 120 })
    expect(post.fields.slug).toEqual({ kind: 'string', required: true, unique: {} })
    expect(post.fields.publishedAt).toEqual({ kind: 'datetime', default: { dynamic: true } })
    expect(post.fields.author).toEqual({ kind: 'reference', required: true, to: ['person'] })
    expect(post.fields.seo).toMatchObject({ kind: 'object', typeName: 'seo.group' })
    expect(post.fields.blocks?.of?.members?.hero?.fields?.heading).toEqual({ kind: 'string', required: true })
    expect(post.fields.body).toMatchObject({
      kind: 'richText',
      styles: ['normal', 'h2', 'h3'],
      decorators: ['strong', 'em'],
      blocks: { callToAction: { kind: 'object' } },
      annotations: { link: { kind: 'object' }, internalLink: { kind: 'object' } },
    })
    expect(manifest.types.find((type) => type.name === 'seo.redirect')?.plugin).toBe('seo')
    expect(manifest.types.find((type) => type.name === 'page')?.fields.title).toEqual({
      kind: 'string',
      required: true,
      localized: true,
    })
  })
})
