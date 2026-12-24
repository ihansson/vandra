import { defineSchema, defineType, f, type StoredDocument } from '@vandracms/core'

const TIME = '2026-12-01T09:30:00.000Z'

/** A stored document with every system field set. `_rev` is left for the store to assign. */
export function makeDoc(id: string, type = 'post', fields: Record<string, unknown> = {}): StoredDocument {
  return {
    _id: id,
    _type: type,
    _rev: '',
    _createdAt: TIME,
    _updatedAt: TIME,
    _updatedBy: 'testkit:1',
    ...fields,
  }
}

/** The document without `_rev`, for comparing what was written with what was read back. */
export function content(doc: StoredDocument | null | undefined): Record<string, unknown> | null {
  if (!doc) return null
  const { _rev: _ignored, ...rest } = doc
  return rest
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iterable) out.push(item)
  return out
}

export function ids(docs: Array<{ _id: string } | null>): Array<string | null> {
  return docs.map((doc) => doc?._id ?? null)
}

export function sortedIds(docs: Array<{ _id: string }>): string[] {
  return docs.map((doc) => doc._id).sort()
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Polls `condition` until it holds or `timeoutMs` passes. */
export async function eventually(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (condition()) return true
    await delay(10)
  }
  return condition()
}

/** A document that exercises every JSON shape a store must keep exactly. */
export function richDoc(id: string): StoredDocument {
  return makeDoc(id, 'post', {
    _locale: 'pt-BR',
    _translationKey: 'tk-1',
    _baseRev: 'base-rev-1',
    title: 'Olá, мир, 世界 🌍 "quoted" \\ back\nslash',
    empty: '',
    zero: 0,
    negative: -42.5,
    fraction: 0.1,
    large: 9007199254740991,
    yes: true,
    no: false,
    nothing: null,
    tags: ['a', 'b', 'a'],
    emptyList: [],
    emptyObject: {},
    author: { _ref: 'ada-lovelace' },
    image: { _ref: 'asset-1', alt: 'A picture', crop: { top: 0, bottom: 0.1, left: 0, right: 0 } },
    body: [
      { _key: 'k1', _type: 'block', children: [{ _key: 's1', _type: 'span', text: 'Hello', marks: [] }] },
      { _key: 'k2', _type: 'image', asset: { _ref: 'asset-2' } },
    ],
    nested: { a: { b: { c: { d: [1, [2, 3], { e: 'deep' }] } } } },
    long: 'x'.repeat(100_000),
  })
}

/**
 * The schema the kit's own documents follow. A store with `bind` is given it
 * before the checks run, as core would, so a store that needs the schema to
 * translate a query can show what it does with one.
 */
export const KIT_SCHEMA = defineSchema({
  types: [
    defineType({
      name: 'post',
      fields: {
        title: f.string(),
        rank: f.number(),
        n: f.number(),
        tags: f.array(f.string()),
        category: f.string(),
        at: f.datetime(),
      },
    }),
    defineType({ name: 'page', fields: { title: f.string(), rank: f.number() } }),
  ],
})
