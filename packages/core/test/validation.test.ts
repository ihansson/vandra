import { describe, expect, it } from 'vitest'
import {
  assertValid,
  defineSchema,
  defineType,
  f,
  type LookupTarget,
  linkHref,
  type StandardSchemaV1,
  type StoredDocument,
  storeLookups,
  type ValidationLookups,
  VandraError,
  validateDocument,
  validateValue,
  validationError,
} from '../src/index.js'
import { schema } from './fixtures/schema.js'

/** A tiny Standard Schema validator, standing in for Zod, Valibot or ArkType. */
function pattern(re: RegExp, message = `Must match ${re}`): StandardSchemaV1<string> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) =>
        typeof value === 'string' && re.test(value) ? { value } : { issues: [{ message }] },
    },
  }
}

function lookups(
  docs: Record<string, LookupTarget>,
  taken: (check: Parameters<NonNullable<ValidationLookups['isTaken']>>[0]) => boolean = () => false,
): ValidationLookups & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    async documents(ids) {
      return new Map(ids.flatMap((id) => (docs[id] ? [[id, docs[id]] as const] : [])))
    },
    async isTaken(check) {
      calls.push(check)
      return taken(check)
    },
  }
}

const world = {
  ada: { _type: 'person', published: true },
  draftperson: { _type: 'person', published: false },
  acme: { _type: 'organisation', published: true },
  about: { _type: 'page', published: true },
  hello: { _type: 'post', published: true },
  img1: { _type: 'vandra.asset', published: true, mimeType: 'image/png' },
  pdf1: { _type: 'vandra.asset', published: true, mimeType: 'application/pdf' },
} satisfies Record<string, LookupTarget>

const validPost = {
  _id: 'hello',
  _type: 'post',
  _locale: 'en',
  _translationKey: 'hello',
  title: 'Hello world',
  slug: 'hello-world',
  author: { _ref: 'ada' },
  publishedAt: '2026-12-14T10:00:00.000Z',
  status: 'writing',
  tags: ['a', 'b'],
  coAuthors: [{ _key: 'k1', _ref: 'ada' }],
  body: [
    {
      _type: 'block',
      _key: 'b1',
      style: 'h2',
      children: [
        { _type: 'span', _key: 's1', text: 'See ', marks: [] },
        { _type: 'span', _key: 's2', text: 'this', marks: ['strong', 'm1'] },
      ],
      markDefs: [{ _type: 'link', _key: 'm1', href: '/x' }],
    },
    { _type: 'callToAction', _key: 'b2', label: 'Go', page: { _ref: 'about' } },
  ],
  seo: { title: 'Hello' },
  blocks: [
    {
      _type: 'hero',
      _key: 'h1',
      heading: 'Hi',
      image: { _ref: 'img1', alt: 'A', crop: { top: 0, bottom: 0.2, left: 0, right: 0 } },
    },
    { _type: 'quote', _key: 'q1', text: 'Words' },
  ],
}

const rules = (result: { issues: Array<{ rule: string }> }) => result.issues.map((i) => i.rule)

describe('validateDocument: documents and system fields', () => {
  it('passes a valid document at both levels', async () => {
    for (const level of ['structural', 'complete'] as const) {
      const result = await validateDocument(schema, validPost, { level, lookups: lookups(world) })
      expect(result.issues).toEqual([])
      expect(result).toMatchObject({ ok: true, skipped: [] })
    }
  })

  it('rejects non-objects, unknown types and a missing _type', async () => {
    expect(rules(await validateDocument(schema, 'x', { level: 'structural' }))).toEqual(['type'])
    const unknown = await validateDocument(schema, { _id: 'a', _type: 'nope' }, { level: 'structural' })
    expect(unknown.issues[0]).toMatchObject({ path: ['_type'], rule: 'unknown_type' })
    expect(unknown.issues[0]!.expected).toContain('post')
    expect(rules(await validateDocument(schema, { _id: 'a' }, { level: 'structural' }))).toEqual([
      'unknown_type',
    ])
  })

  it('checks ids, system fields and fields starting with _', async () => {
    const result = await validateDocument(
      schema,
      { _id: 'Bad.Id', _type: 'person', _rev: 3, _createdAt: '2026-01-01', _status: 'draft', _locale: 'en' },
      { level: 'structural' },
    )
    expect(result.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['_id', 'id'],
      ['_rev', 'system'],
      ['_createdAt', 'system'],
      ['_status', 'unknown_field'],
      ['_locale', 'unknown_field'],
    ])
  })

  it('needs _locale and _translationKey on a document-localised type', async () => {
    const { _locale, _translationKey, ...rest } = validPost
    const result = await validateDocument(schema, rest, { level: 'structural', lookups: lookups(world) })
    expect(result.issues.map((i) => [i.path[0], i.rule])).toEqual([
      ['_locale', 'locale'],
      ['_translationKey', 'system'],
    ])
    const wrong = await validateDocument(
      schema,
      { ...validPost, _locale: 'es' },
      { level: 'structural', lookups: lookups(world) },
    )
    expect(wrong.issues[0]).toMatchObject({
      path: ['_locale'],
      rule: 'locale',
      expected: 'one of: en, de, fr',
    })
  })

  it('fixes the id of singletons, localised ones included', async () => {
    const settings = await validateDocument(
      schema,
      { _id: 'other', _type: 'settings' },
      { level: 'structural' },
    )
    expect(settings.issues[0]).toMatchObject({ rule: 'singleton', expected: '"settings"' })
    const home = { _type: 'homepage', _locale: 'de', _translationKey: 'homepage' }
    expect(
      (await validateDocument(schema, { ...home, _id: 'homepage-de' }, { level: 'structural' })).ok,
    ).toBe(true)
    expect(
      rules(await validateDocument(schema, { ...home, _id: 'homepage' }, { level: 'structural' })),
    ).toEqual(['singleton'])
  })

  it('reports an id already used by a document of another type', async () => {
    const result = await validateDocument(
      schema,
      { _id: 'ada', _type: 'organisation', legalName: 'X' },
      {
        level: 'structural',
        lookups: lookups(world),
      },
    )
    expect(result.issues[0]).toMatchObject({ path: ['_id'], rule: 'id_taken' })
    const same = await validateDocument(
      schema,
      { _id: 'ada', _type: 'person', name: 'Ada' },
      {
        level: 'structural',
        lookups: lookups(world),
      },
    )
    expect(same.ok).toBe(true)
  })
})

describe('validateDocument: shapes', () => {
  const check = async (fields: Record<string, unknown>, level: 'structural' | 'complete' = 'structural') =>
    validateDocument(schema, { ...validPost, ...fields }, { level, lookups: lookups(world) })

  it('checks every scalar kind', async () => {
    const result = await check({
      title: 5,
      rating: Number.NaN,
      featured: 'yes',
      publishedAt: '2026-12-14T10:00:00+01:00',
      status: 'published',
    })
    expect(result.issues.map((i) => [i.path[0], i.rule])).toEqual([
      ['title', 'type'],
      ['publishedAt', 'type'],
      ['status', 'enum'],
      ['rating', 'type'],
      ['featured', 'type'],
    ])
    expect(result.issues.find((i) => i.path[0] === 'status')!.expected).toBe('one of: idea, writing, done')
    expect(result.issues.find((i) => i.path[0] === 'publishedAt')!.expected).toContain(
      'YYYY-MM-DDTHH:mm:ss.sssZ',
    )
  })

  it('checks dates and JSON values', async () => {
    const s = defineSchema({
      types: [defineType({ name: 'event', fields: { day: f.date(), data: f.json() } })],
    })
    const ok = await validateDocument(
      s,
      { _id: 'e', _type: 'event', day: '2026-02-28', data: { a: [1, null, 'x'] } },
      { level: 'structural' },
    )
    expect(ok.issues).toEqual([])
    const bad = await validateDocument(
      s,
      { _id: 'e', _type: 'event', day: '2026-02-30', data: { a: Number.POSITIVE_INFINITY } },
      { level: 'structural' },
    )
    expect(bad.issues.map((i) => [i.path[0], i.rule])).toEqual([
      ['day', 'type'],
      ['data', 'type'],
    ])
  })

  it('rejects null anywhere outside JSON, and unknown fields', async () => {
    const result = await check({ rating: null, seo: { title: 'x', keywords: 'y' }, tags: ['a', null] })
    expect(result.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['rating', 'null'],
      ['tags.1', 'null'],
      ['seo.keywords', 'unknown_field'],
    ])
  })

  it('needs a valid, unique _key on every object in an array and addresses items by key', async () => {
    const result = await check({
      blocks: [
        { _type: 'quote', text: 'no key' },
        { _type: 'quote', _key: 'a b', text: 'bad key' },
        { _type: 'quote', _key: 'q1', text: 1 },
        { _type: 'quote', _key: 'q1', text: 'again' },
      ],
    })
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['blocks', 0, '_key'], 'key'],
      [['blocks', 1, '_key'], 'key'],
      [['blocks', { _key: 'q1' }, 'text'], 'type'],
      [['blocks', { _key: 'q1' }], 'duplicate_key'],
    ])
  })

  it('checks union tags', async () => {
    const result = await check({
      blocks: [
        { _key: 'a', heading: 'x' },
        { _key: 'b', _type: 'teamList' },
      ],
    })
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['blocks', { _key: 'a' }, '_type'], 'type'],
      [['blocks', { _key: 'b' }, '_type'], 'enum'],
    ])
    expect(result.issues[1]!.expected).toBe('one of: hero, quote')
  })

  it('checks reference and asset shapes', async () => {
    const result = await check({
      author: 'ada',
      owner: { _ref: 'Ada' },
      coAuthors: [{ _key: 'k', _ref: 'ada', extra: 1 }],
      blocks: [
        {
          _type: 'hero',
          _key: 'h',
          heading: 'x',
          image: { _ref: 'img1', crop: { top: 2, bottom: 0, left: 0 }, hotspot: 'x', caption: 'no' },
        },
      ],
    })
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['author'], 'type'],
      [['owner', '_ref'], 'id'],
      [['coAuthors', { _key: 'k' }, 'extra'], 'unknown_field'],
      [['blocks', { _key: 'h' }, 'image', 'caption'], 'unknown_field'],
      [['blocks', { _key: 'h' }, 'image', 'crop', 'top'], 'type'],
      [['blocks', { _key: 'h' }, 'image', 'crop', 'right'], 'type'],
      [['blocks', { _key: 'h' }, 'image', 'hotspot'], 'type'],
    ])
  })

  it('accepts per-use asset fields that the schema declares', async () => {
    const page = { _id: 'p', _type: 'page', title: { en: 'P' }, slug: 'p', featuredPost: { _ref: 'hello' } }
    const ok = await validateDocument(
      schema,
      { ...page, cover: { _ref: 'img1', caption: 'Nice', alt: 'A' } },
      {
        level: 'complete',
        lookups: lookups(world),
      },
    )
    expect(ok.issues).toEqual([])
  })
})

describe('validateDocument: localised fields', () => {
  const page = { _id: 'p', _type: 'page', slug: 'p', featuredPost: { _ref: 'hello' } }

  it('validates each locale on its own and rejects unknown locales', async () => {
    const result = await validateDocument(
      schema,
      { ...page, title: { en: 'Hi', de: 3, es: 'Hola' } },
      { level: 'structural', lookups: lookups(world) },
    )
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['title', 'de'], 'type'],
      [['title', 'es'], 'locale'],
    ])
    expect(
      rules(
        await validateDocument(
          schema,
          { ...page, title: 'Hi' },
          { level: 'structural', lookups: lookups(world) },
        ),
      ),
    ).toEqual(['type'])
  })

  it('requires the default locale only, and only to publish', async () => {
    const draft = { ...page, title: { de: 'Hallo' } }
    expect((await validateDocument(schema, draft, { level: 'structural', lookups: lookups(world) })).ok).toBe(
      true,
    )
    const result = await validateDocument(schema, draft, { level: 'complete', lookups: lookups(world) })
    expect(result.issues).toEqual([
      expect.objectContaining({ path: ['title', 'en'], rule: 'required', level: 'complete' }),
    ])
  })
})

describe('validateDocument: rich text', () => {
  const check = (body: unknown[]) =>
    validateDocument(schema, { ...validPost, body }, { level: 'structural', lookups: lookups(world) })

  it('checks styles, lists, decorators, annotations and custom blocks', async () => {
    const result = await check([
      {
        _type: 'block',
        _key: 'b1',
        style: 'h1',
        listItem: 'bullet',
        level: 0,
        children: [{ _type: 'span', _key: 's1', text: 'x', marks: ['underline', 'nope'] }],
        markDefs: [{ _type: 'footnote', _key: 'm1' }],
      },
      { _type: 'video', _key: 'b2' },
      { _type: 'callToAction', _key: 'b3', label: 3, page: { _ref: 'about' } },
      {
        _type: 'block',
        _key: 'b4',
        children: [
          { _type: 'image', _key: 'i' },
          { _type: 'span', _key: 's', text: 1 },
        ],
      },
    ])
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['body', { _key: 'b1' }, 'style'], 'rich_text'],
      [['body', { _key: 'b1' }, 'level'], 'type'],
      [['body', { _key: 'b1' }, 'markDefs', { _key: 'm1' }, '_type'], 'rich_text'],
      [['body', { _key: 'b1' }, 'children', { _key: 's1' }, 'marks', 0], 'rich_text'],
      [['body', { _key: 'b1' }, 'children', { _key: 's1' }, 'marks', 1], 'rich_text'],
      [['body', { _key: 'b2' }, '_type'], 'rich_text'],
      [['body', { _key: 'b3' }, 'label'], 'type'],
      [['body', { _key: 'b4' }, 'children', { _key: 'i' }, '_type'], 'rich_text'],
      [['body', { _key: 'b4' }, 'children', { _key: 's' }, 'text'], 'type'],
    ])
  })

  it('uses the default styles and lists when the field names none', async () => {
    const s = defineSchema({ types: [defineType({ name: 'note', fields: { body: f.richText() } })] })
    const body = [
      {
        _type: 'block',
        _key: 'a',
        style: 'blockquote',
        listItem: 'number',
        level: 2,
        children: [{ _type: 'span', _key: 's', text: 'x', marks: ['code'] }],
      },
    ]
    expect(
      (await validateDocument(s, { _id: 'n', _type: 'note', body }, { level: 'structural' })).issues,
    ).toEqual([])
  })

  it('collects references inside rich text', async () => {
    const result = await check([{ _type: 'callToAction', _key: 'c', label: 'Go', page: { _ref: 'missing' } }])
    expect(result.issues).toEqual([
      expect.objectContaining({ path: ['body', { _key: 'c' }, 'page'], rule: 'reference_missing' }),
    ])
  })
})

describe('validateDocument: references', () => {
  const check = (fields: Record<string, unknown>, level: 'structural' | 'complete' = 'structural') =>
    validateDocument(schema, { ...validPost, ...fields }, { level, lookups: lookups(world) })

  it('needs targets to exist and be of an allowed type', async () => {
    const result = await check({
      author: { _ref: 'nobody' },
      owner: { _ref: 'about' },
      coAuthors: [{ _key: 'k', _ref: 'acme' }],
    })
    expect(result.issues.map((i) => [i.path, i.rule])).toEqual([
      [['author'], 'reference_missing'],
      [['owner'], 'reference_type'],
      [['coAuthors', { _key: 'k' }], 'reference_type'],
    ])
    expect(result.issues[1]!.expected).toBe('a document of type person, organisation')
  })

  it('allows drafts to point at unpublished targets, but not published documents', async () => {
    expect((await check({ author: { _ref: 'draftperson' } })).ok).toBe(true)
    const result = await check({ author: { _ref: 'draftperson' } }, 'complete')
    expect(result.issues).toEqual([
      expect.objectContaining({ path: ['author'], rule: 'reference_unpublished' }),
    ])
  })

  it('exempts weak references from integrity checks, but not from shape checks', async () => {
    const person = { _id: 'p1', _type: 'person', name: 'P' }
    const ok = await validateDocument(
      schema,
      { ...person, favouritePost: { _ref: 'gone' } },
      { level: 'complete', lookups: lookups(world) },
    )
    expect(ok.issues).toEqual([])
    const bad = await validateDocument(
      schema,
      { ...person, favouritePost: { _ref: 'Gone!' } },
      { level: 'complete', lookups: lookups(world) },
    )
    expect(rules(bad)).toEqual(['id'])
  })

  it('checks asset targets and the accepted MIME types', async () => {
    const person = { _id: 'p1', _type: 'person', name: 'P' }
    const run = (ref: string) =>
      validateDocument(
        schema,
        { ...person, photo: { _ref: ref } },
        { level: 'structural', lookups: lookups(world) },
      )
    expect((await run('img1')).ok).toBe(true)
    expect(rules(await run('pdf1'))).toEqual(['asset_type'])
    expect(rules(await run('ada'))).toEqual(['reference_type'])
  })

  it('says which checks were skipped when no lookups are given', async () => {
    const result = await validateDocument(schema, validPost, { level: 'complete' })
    expect(result).toMatchObject({ ok: true, skipped: ['references', 'unique'] })
  })
})

describe('validateDocument: the complete level', () => {
  const run = (fields: Record<string, unknown>, level: 'structural' | 'complete', l = lookups(world)) =>
    validateDocument(schema, { ...validPost, ...fields }, { level, lookups: l })

  it('lets a draft miss required fields, but not a published document', async () => {
    const { title, author, ...draft } = validPost
    expect((await validateDocument(schema, draft, { level: 'structural', lookups: lookups(world) })).ok).toBe(
      true,
    )
    const result = await validateDocument(schema, draft, { level: 'complete', lookups: lookups(world) })
    expect(result.issues.map((i) => [i.path[0], i.rule, i.level])).toEqual([
      ['title', 'required', 'complete'],
      ['author', 'required', 'complete'],
    ])
  })

  it('checks required fields inside objects and array items that are present', async () => {
    const result = await run({ blocks: [{ _type: 'quote', _key: 'q' }] }, 'complete')
    expect(result.issues).toEqual([
      expect.objectContaining({ path: ['blocks', { _key: 'q' }, 'text'], rule: 'required' }),
    ])
  })

  it('checks min and max on strings, numbers, arrays and rich text', async () => {
    const s = defineSchema({
      types: [
        defineType({
          name: 'thing',
          fields: {
            name: f.string().min(2).max(3),
            score: f.number().min(0).max(10),
            items: f.array(f.string()).max(1),
            body: f.richText().min(1),
          },
        }),
      ],
    })
    const doc = { _id: 't', _type: 'thing', name: '🙂', score: 11, items: ['a', 'b'], body: [] }
    expect((await validateDocument(s, doc, { level: 'structural' })).ok).toBe(true)
    const result = await validateDocument(s, doc, { level: 'complete' })
    expect(result.issues.map((i) => [i.path[0], i.rule, i.expected])).toEqual([
      ['name', 'min', 'at least 2 characters'],
      ['score', 'max', 'at most 10'],
      ['items', 'max', 'at most 1 items'],
      ['body', 'min', 'at least 1 blocks'],
    ])
    const limits = await validateDocument(s, { ...doc, name: 'abcd' }, { level: 'complete' })
    expect(limits.issues[0]).toMatchObject({ rule: 'max', message: 'Must be at most 3 characters.' })
  })

  it('runs Standard Schema validators, synchronous or not, with their paths', async () => {
    const asyncCheck: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value) =>
          (value as { a?: number }).a === 1
            ? { value }
            : { issues: [{ message: 'a must be 1', path: [{ key: 'a' }] }] },
      },
    }
    const throws: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: () => {
          throw new Error('boom')
        },
      },
    }
    const s = defineSchema({
      types: [
        defineType({
          name: 'thing',
          fields: {
            slug: f.string().validate(pattern(/^[a-z0-9-]+$/, 'Lowercase only')),
            data: f.json().validate(asyncCheck),
            tags: f.array(f.string().validate(pattern(/^#/))),
            bad: f.string().validate(throws),
          },
        }),
      ],
    })
    const doc = {
      _id: 't',
      _type: 'thing',
      slug: 'Hello World',
      data: { a: 2 },
      tags: ['#ok', 'nope'],
      bad: 'x',
    }
    expect((await validateDocument(s, doc, { level: 'structural' })).ok).toBe(true)
    const result = await validateDocument(s, doc, { level: 'complete' })
    expect(result.issues.map((i) => [i.path, i.rule, i.message])).toEqual([
      [['slug'], 'custom', 'Lowercase only'],
      [['data', 'a'], 'custom', 'a must be 1'],
      [['tags', 1], 'custom', 'Must match /^#/'],
      [['bad'], 'custom', 'A custom validator failed: boom'],
    ])
  })

  it('runs custom validators per locale on localised fields', async () => {
    const s = defineSchema({
      locales: ['en', 'de'],
      types: [
        defineType({
          name: 'thing',
          fields: {
            slug: f
              .string()
              .localized()
              .validate(pattern(/^[a-z]+$/)),
          },
        }),
      ],
    })
    const result = await validateDocument(
      s,
      { _id: 't', _type: 'thing', slug: { en: 'ok', de: 'Nein' } },
      { level: 'complete' },
    )
    expect(result.issues.map((i) => i.path)).toEqual([['slug', 'de']])
  })

  it('checks unique fields, scoped to the locale on a document-localised type', async () => {
    const l = lookups(world, (check) => check.value === 'taken')
    const result = await run({ slug: 'taken' }, 'complete', l)
    expect(result.issues).toEqual([expect.objectContaining({ path: ['slug'], rule: 'unique' })])
    expect(l.calls).toEqual([
      { type: 'post', field: 'slug', value: 'taken', scope: { _locale: 'en' }, excludeId: 'hello' },
    ])
    expect((await run({ slug: 'free' }, 'complete', l)).ok).toBe(true)
    const structural = lookups(world, () => true)
    expect((await run({ slug: 'taken' }, 'structural', structural)).ok).toBe(true)
    expect(structural.calls).toEqual([])
  })

  it('passes an explicit uniqueness scope', async () => {
    const s = defineSchema({
      types: [
        defineType({
          name: 'item',
          fields: { section: f.string(), slug: f.string().unique({ scope: ['section'] }) },
        }),
      ],
    })
    const l = lookups({})
    await validateDocument(
      s,
      { _id: 'i', _type: 'item', section: 'docs', slug: 'a' },
      { level: 'complete', lookups: l },
    )
    expect(l.calls).toEqual([
      { type: 'item', field: 'slug', value: 'a', scope: { section: 'docs' }, excludeId: 'i' },
    ])
  })
})

describe('validateValue', () => {
  it('validates one value, as for a deep patch path', async () => {
    const field = f.object({ heading: f.string().required(), image: f.asset() })
    const result = await validateValue(
      schema,
      field,
      { heading: 1 },
      { level: 'structural', path: ['blocks', { _key: 'h' }] },
    )
    expect(result.issues).toEqual([
      expect.objectContaining({ path: ['blocks', { _key: 'h' }, 'heading'], rule: 'type' }),
    ])
    expect(
      (await validateValue(schema, f.string().required(), undefined, { level: 'complete' })).issues[0]!.rule,
    ).toBe('required')
    expect(
      (await validateValue(schema, f.reference('person'), { _ref: 'ada' }, { level: 'structural' })).skipped,
    ).toEqual(['references'])
    const keyed = await validateValue(
      schema,
      f.reference('person'),
      { _ref: 'ada', _key: 'k' },
      { level: 'structural', inArray: true, lookups: lookups(world) },
    )
    expect(keyed.ok).toBe(true)
  })
})

describe('errors', () => {
  it('turns issues into one structured validation error', async () => {
    const result = await validateDocument(
      schema,
      { ...validPost, tags: ['a', 5], blocks: [{ _type: 'quote', _key: 'q', text: 1 }] },
      {
        level: 'structural',
        lookups: lookups(world),
      },
    )
    const error = validationError(result.issues)
    expect(error).toBeInstanceOf(VandraError)
    expect(error.code).toBe('validation')
    expect(error.message).toBe('tags[1]: Expected a string, got number 5. (and 1 more)')
    expect(error.path).toEqual(['tags'])
    expect((error.details!.issues as unknown[]).length).toBe(2)
    expect(() => assertValid(result)).toThrow(VandraError)
    expect(() => assertValid({ ok: true, issues: [], warnings: [], skipped: [] })).not.toThrow()
    expect(JSON.parse(JSON.stringify(error))).toMatchObject({ code: 'validation', path: ['tags'] })
  })
})

describe('storeLookups', () => {
  const docs: Record<'published' | 'draft', StoredDocument[]> = {
    published: [
      { _id: 'ada', _type: 'person', _rev: '1', _createdAt: '', _updatedAt: '', _updatedBy: '', name: 'Ada' },
      {
        _id: 'img1',
        _type: 'vandra.asset',
        _rev: '1',
        _createdAt: '',
        _updatedAt: '',
        _updatedBy: '',
        mimeType: 'image/png',
      },
      {
        _id: 'p1',
        _type: 'post',
        _rev: '1',
        _createdAt: '',
        _updatedAt: '',
        _updatedBy: '',
        slug: 'a',
        _locale: 'en',
      },
    ],
    draft: [
      { _id: 'bob', _type: 'person', _rev: '1', _createdAt: '', _updatedAt: '', _updatedBy: '', name: 'Bob' },
    ],
  }
  const store = {
    name: 'fake',
    apiVersion: 1 as const,
    capabilities: {
      query: false,
      transactions: false,
      drafts: true,
      history: false,
      search: false,
      watch: false,
      version: false,
      concurrentWriters: false,
    },
    async get(ids: string[], opts?: { perspective?: 'published' | 'draft' }) {
      const copy = docs[opts?.perspective ?? 'published']
      return ids.map((id) => copy.find((d) => d._id === id) ?? null)
    },
    async *list(type: string | null, opts?: { perspective?: 'published' | 'draft' }) {
      for (const doc of docs[opts?.perspective ?? 'published'])
        if (type === null || doc._type === type) yield doc
    },
    async write() {
      return { ok: true, results: [] }
    },
  }

  it('finds documents in either copy and says which are published', async () => {
    const found = await storeLookups(store).documents(['ada', 'bob', 'img1', 'nobody'])
    expect(Object.fromEntries(found)).toEqual({
      ada: { _type: 'person', published: true },
      bob: { _type: 'person', published: false },
      img1: { _type: 'vandra.asset', published: true, mimeType: 'image/png' },
    })
  })

  it('checks uniqueness among published copies, within the scope, ignoring the document itself', async () => {
    const { isTaken } = storeLookups(store)
    const base = { type: 'post', field: 'slug', value: 'a', scope: { _locale: 'en' }, excludeId: 'p2' }
    expect(await isTaken!(base)).toBe(true)
    expect(await isTaken!({ ...base, excludeId: 'p1' })).toBe(false)
    expect(await isTaken!({ ...base, scope: { _locale: 'de' } })).toBe(false)
  })
})

describe('link addresses', () => {
  const check = (value: unknown) => linkHref()['~standard'].validate(value) as { issues?: unknown[] }
  it('refuses schemes that run script or carry data', () => {
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' java\tscript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
    ])
      expect([href, check(href).issues?.length]).toEqual([href, 1])
  })
  it('lets ordinary addresses, paths and fragments through', () => {
    for (const href of [
      'https://example.com/a?b=c',
      'http://example.com',
      'mailto:a@example.com',
      'tel:+4612345',
      '/pricing',
      '#top',
      'example.com/x',
      '../up',
      '?q=a:b',
    ])
      expect([href, check(href).issues]).toEqual([href, undefined])
  })
  it('takes other schemes when told to', () => {
    const wide = linkHref({ schemes: ['https', 'sms'] })['~standard']
    expect((wide.validate('sms:+4612345') as { issues?: unknown[] }).issues).toBeUndefined()
    expect((wide.validate('http://example.com') as { issues?: unknown[] }).issues).toHaveLength(1)
  })
})
