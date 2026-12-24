/**
 * Type-level tests, checked by `tsc` and never run. Each rule has a wrong
 * variant marked with `@ts-expect-error`.
 */
import { type Doc, defineConfig, type StoredDocument } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { expectTypeOf } from 'vitest'
import { createClient } from '../src/index.js'
import { type Schema, schema } from './fixtures.js'

declare const url: string
const vandra = createClient<Schema>({ url })

// --- Queries ---------------------------------------------------------------

const posts = await vandra.from('post').select({ title: true, author: { name: true } })
expectTypeOf(posts).toEqualTypeOf<Array<{ title: string; author: { name: string } }>>()
// @ts-expect-error not a type in the schema
vandra.from('article')

// No locale: a localised field is its whole map. A default locale collapses it.
expectTypeOf(await vandra.from('post').select({ summary: true }).first()).toEqualTypeOf<{
  summary?: { en?: string; de?: string }
} | null>()
const german = createClient<Schema>({ url, locale: 'de' })
expectTypeOf(await german.from('post').select({ summary: true }).first()).toEqualTypeOf<{
  summary?: string
} | null>()
const settingsGerman = await german.singleton('settings').select({ siteName: true, tagline: true })
expectTypeOf(settingsGerman).toEqualTypeOf<{ siteName: string; tagline?: string } | null>()
// @ts-expect-error not a locale of the schema
createClient<Schema>({ url, locale: 'fr' })

// --- Singletons ------------------------------------------------------------

expectTypeOf(await vandra.singleton('settings').select({ siteName: true })).toEqualTypeOf<{
  siteName: string
} | null>()
// @ts-expect-error a singleton localised per document needs a locale
vandra.singleton('homepage')
expectTypeOf(await vandra.singleton('homepage', { locale: 'de' }).select({ heading: true })).toEqualTypeOf<{
  heading: string
} | null>()
// @ts-expect-error not a singleton
vandra.singleton('post')

// --- The config form infers the schema --------------------------------------

const local = createClient({ config: defineConfig({ schema, store: memoryStore() }) })
expectTypeOf(await local.from('person').select({ name: true })).toEqualTypeOf<Array<{ name: string }>>()

// --- Writes ----------------------------------------------------------------

const made = await vandra.documents.create({ type: 'post', document: { title: 'Hi', slug: 'hi' } })
expectTypeOf(made.document).toEqualTypeOf<Doc<Schema, 'post'>>()
// @ts-expect-error not a field of post
vandra.documents.create({ type: 'post', document: { titel: 'Hi' } })
// @ts-expect-error wrong value type
vandra.documents.create({ type: 'post', document: { title: 1 } })
// @ts-expect-error post is not localised per document
vandra.documents.create({ type: 'post', locale: 'de' })
vandra.documents.create({ type: 'homepage', locale: 'de', document: { heading: 'Hallo' } })
// @ts-expect-error assets are uploaded, not created
vandra.documents.create({ type: 'vandra.asset' })

// A patch named by type checks top-level paths and values.
const patched = await vandra.documents.patch({
  type: 'post',
  id: 'hi',
  patch: [
    { set: { path: ['title'], value: 'New' } },
    { insert: { path: ['tags'], value: 'news' } },
    { set: { path: ['summary', 'de'], value: 'Neu' } },
  ],
})
expectTypeOf(patched.document).toEqualTypeOf<Doc<Schema, 'post'>>()
// @ts-expect-error not a field of post
vandra.documents.patch({ type: 'post', id: 'hi', patch: [{ set: { path: ['titel'], value: 'x' } }] })
// @ts-expect-error title is a string
vandra.documents.patch({ type: 'post', id: 'hi', patch: [{ set: { path: ['title'], value: 1 } }] })
// @ts-expect-error title is not an array
vandra.documents.patch({ type: 'post', id: 'hi', patch: [{ insert: { path: ['title'], value: 'x' } }] })

// Without a type the patch and the result are untyped.
const loose = await vandra.documents.patch({ id: 'hi', patch: [{ set: { path: ['anything'], value: 1 } }] })
expectTypeOf(loose.document).toEqualTypeOf<StoredDocument>()

const got = await vandra.documents.get({ type: 'person', id: 'ada' })
expectTypeOf(got.document?.name).toEqualTypeOf<string | undefined>()
// @ts-expect-error a type argument without the type value
vandra.documents.get<'person'>({ id: 'ada' })
// @ts-expect-error not a type in the schema
vandra.documents.get({ type: 'nope', id: 'ada' })

// The builder form checks field names and values.
const built = await vandra.documents.patch({ type: 'post', id: 'hi' }, (p) =>
  p.set('title', 'New').insert('tags', 'news').setIn(['summary', 'de'], 'Neu'),
)
expectTypeOf(built.document).toEqualTypeOf<Doc<Schema, 'post'>>()
// @ts-expect-error not a field of post
vandra.documents.patch({ type: 'post', id: 'hi' }, (p) => p.set('titel', 'x'))
// @ts-expect-error title is a string
vandra.documents.patch({ type: 'post', id: 'hi' }, (p) => p.set('title', 1))
// @ts-expect-error title is not an array
vandra.documents.patch({ type: 'post', id: 'hi' }, (p) => p.insert('title', 'x'))
// Untyped, any field name goes.
vandra.documents.patch({ id: 'hi' }, (p) => p.set('anything', 1))

// --- Calls by name ---------------------------------------------------------

expectTypeOf((await vandra.call('documents.publish', { documents: [{ id: 'hi' }] })).published).toEqualTypeOf<
  Array<{ id: string; rev: string }>
>()
expectTypeOf(await vandra.call('seo.audit', { id: 'hi' })).toEqualTypeOf<unknown>()
// @ts-expect-error missing required input
vandra.call('documents.publish', {})
expectTypeOf((await vandra.system.info()).actor.anonymous).toEqualTypeOf<boolean>()

// remove takes the item as the writer saw it.
vandra.documents.patch({
  type: 'post',
  id: 'hi',
  patch: [{ remove: { path: ['tags'], key: 'k', expect: 'news' } }],
})
vandra.documents.patch({ type: 'post', id: 'hi' }, (p) => p.remove('tags', 'k', { expect: 'news' }))
// @ts-expect-error tags hold strings
vandra.documents.patch({ type: 'post', id: 'hi' }, (p) => p.remove('tags', 'k', { expect: 1 }))
