import { defineSchema, defineType, type FieldManifest, f } from '@vandracms/core'
import { defineStudio, type StudioInput, type FieldInputProps as StudioProps } from '@vandracms/studio'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { colour, seo, slug, url } from '../src/index.js'
import {
  ColourInput,
  type FieldInputProps,
  fieldsStudio,
  SeoTextInput,
  SlugInput,
  UrlInput,
} from '../src/studio/index.js'
import { sourceText, typingSlug } from '../src/studio/inputs.js'
import { setStep } from '../src/studio/shell.js'

const schema = defineSchema({
  types: [
    defineType({
      name: 'page',
      fields: {
        title: f.string(),
        slug: slug({ source: 'title' }).required(),
        accent: colour({ alpha: true, presets: ['#1f5fd0'] }),
        link: url(),
        seo: seo(),
      },
    }),
  ],
})
const fields = schema.toJSON().types[0]!.fields

function props(
  name: string,
  field: FieldManifest,
  value: unknown,
  doc: Record<string, unknown> = {},
): FieldInputProps {
  return {
    name,
    field,
    path: [name],
    value,
    doc,
    onChange() {},
    issues: new Map(),
    readOnly: false,
    epoch: 0,
  }
}
const render = (input: (p: FieldInputProps) => unknown, p: FieldInputProps) =>
  renderToStaticMarkup(createElement(input as any, p))

describe('the Studio plugin', () => {
  it('registers an input for each field type', () => {
    const plugin = fieldsStudio()
    expect(plugin.name).toBe('fields')
    expect(Object.keys(plugin.inputs).sort()).toEqual([
      'fields.colour',
      'fields.seoText',
      'fields.slug',
      'fields.url',
    ])
    // Every type name the schema half writes into the manifest has an input, except the group itself.
    expect(fields.slug!.typeName! in plugin.inputs).toBe(true)
    expect(fields.seo!.fields!.title!.typeName! in plugin.inputs).toBe(true)
    expect(fields.seo!.typeName! in plugin.inputs).toBe(false)
  })

  it('fits the Studio’s own types', () => {
    expectTypeOf<Omit<FieldInputProps, 'strings'>>().toEqualTypeOf<StudioProps>()
    expectTypeOf(SlugInput).toExtend<StudioInput>()
    defineStudio({ plugins: [fieldsStudio()] })
  })
})

describe('inputs', () => {
  it('render with the Studio’s classes, label and help', () => {
    const html = render(SlugInput, props('slug', fields.slug!, 'hello', { title: 'Hello there' }))
    expect(html).toContain('class="vs-field"')
    expect(html).toContain('Slug')
    expect(html).toContain('vs-required')
    expect(html).toContain('Generate from title')
    expect(html).toContain('value="hello"')
  })

  it('show a live hint for a value that will not validate', () => {
    expect(render(SlugInput, props('slug', fields.slug!, 'Bad Slug'))).toContain('vf-hint-warn')
    expect(render(UrlInput, props('link', fields.link!, 'nope'))).toContain('vf-hint-warn')
    expect(render(UrlInput, props('link', fields.link!, 'https://example.com'))).toContain('>Open</a>')
  })

  it('show the server’s issues', () => {
    const p = props('link', fields.link!, 'x')
    p.issues.set('link', [{ path: ['link'], rule: 'custom', message: 'From the server.' } as any])
    const html = render(UrlInput, p)
    expect(html).toContain('vs-field-invalid')
    expect(html).toContain('From the server.')
  })

  it('render colours with presets and opacity', () => {
    const html = render(ColourInput, props('accent', fields.accent!, '#1f5fd080'))
    expect(html).toContain('type="color"')
    expect(html).toContain('value="#1f5fd0"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('50%')
  })

  it('count SEO text against what search results show', () => {
    const title = fields.seo!.fields!.title!
    expect(render(SeoTextInput, props('title', title, 'Short'))).toContain('5 of about 60 characters.')
    const long = render(SeoTextInput, props('title', title, 'x'.repeat(61)))
    expect(long).toContain('vf-hint-warn')
    expect(render(SeoTextInput, props('description', fields.seo!.fields!.description!, ''))).toContain(
      '<textarea',
    )
  })
})

describe('helpers', () => {
  it('tidy a slug while it is typed', () => {
    expect(typingSlug('Hello ', false)).toBe('hello-')
    expect(typingSlug('Hello W', false)).toBe('hello-w')
    expect(typingSlug('hello-', false)).toBe('hello-')
    expect(typingSlug('-', false)).toBe('')
    expect(typingSlug('docs/', true)).toBe('docs/')
    expect(typingSlug('docs/', false)).toBe('docs-')
  })

  it('find the source beside the slug, also per locale', () => {
    expect(sourceText({ title: 'A' }, ['slug'], 'title')).toBe('A')
    expect(sourceText({ hero: { title: 'B' } }, ['hero', 'slug'], 'title')).toBe('B')
    expect(sourceText({ title: { en: 'C', de: 'D' } }, ['slug', 'de'], 'title')).toBe('D')
    expect(sourceText({ title: 'E' }, ['slug', 'de'], 'title')).toBe('E')
    expect(sourceText({}, ['slug'], 'title')).toBe('')
  })

  it('write steps with what they expect to replace', () => {
    expect(setStep({ a: 'x' }, ['a'], 'y')).toEqual([{ set: { path: ['a'], value: 'y', expect: 'x' } }])
    expect(setStep({}, ['a'], 'y')).toEqual([{ set: { path: ['a'], value: 'y', expect: null } }])
    expect(setStep({ a: 'x' }, ['a'], '')).toEqual([{ unset: { path: ['a'], expect: 'x' } }])
    expect(setStep({}, ['a'], undefined)).toEqual([])
    expect(setStep({ a: 'x' }, ['a'], 'x')).toEqual([])
  })
})
