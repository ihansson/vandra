/**
 * One scenario, run over every way of making a client: from a config
 * in-process, from a core instance, and over HTTP. The results must match.
 */
import { defineConfig, isVandraError } from '@vandra/core'
import { memoryStore } from '@vandra/store-memory'
import { afterEach, describe, expect, it } from 'vitest'
import { type Client, createClient } from '../src/index.js'
import { EDITOR_TOKEN, editor, makeAssets, makeCore, type Schema, schema, testServer } from './fixtures.js'

type Pair = {
  writer: Client<Schema>
  reader: Client<Schema>
  /** An anonymous reader with German as its default locale. */
  german: Client<Schema, { loc: 'fallback'; raw: false }>
  close(): Promise<void>
}

const modes: Record<string, () => Pair> = {
  config() {
    // Each client makes its own host over the config. The memory store
    // watches, so they all see each other's writes.
    const config = defineConfig({ schema, store: memoryStore(), assets: makeAssets() })
    const writer = createClient({ config, actor: editor })
    return {
      writer,
      reader: createClient({ config }),
      german: createClient({ config, locale: 'de' }),
      close: () => writer.close(),
    }
  },
  core() {
    const core = makeCore()
    return {
      writer: createClient<Schema>({ core, actor: editor }),
      reader: createClient<Schema>({ core }),
      german: createClient<Schema>({ core, locale: 'de' }),
      close: () => core.close(),
    }
  },
  http() {
    const core = makeCore()
    const server = testServer(core)
    return {
      writer: createClient<Schema>({ url: 'http://cms.test/', token: EDITOR_TOKEN, fetch: server.fetch }),
      reader: createClient<Schema>({ url: 'http://cms.test', fetch: server.fetch }),
      german: createClient<Schema>({ url: 'http://cms.test', fetch: server.fetch, locale: 'de' }),
      close: () => core.close(),
    }
  },
}

let open: Pair | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

for (const [mode, make] of Object.entries(modes))
  describe(`the client ${mode === 'config' ? 'from a config' : mode === 'core' ? 'over a core' : 'over HTTP'}`, () => {
    it('writes with typed operations and reads with typed queries', async () => {
      open = make()
      const { writer, reader } = open

      const ada = await writer.documents.create({
        type: 'person',
        id: 'ada',
        document: { name: 'Ada' },
      })
      expect(ada.document).toMatchObject({ _id: 'ada', _type: 'person', name: 'Ada' })

      await writer.documents.create({
        type: 'post',
        id: 'hello',
        document: {
          title: 'Hello',
          slug: 'hello',
          author: { _ref: 'ada' },
          tags: ['intro'],
          summary: { en: 'Hi', de: 'Hallo' },
          // A Date is sent as the stored datetime form on every transport.
          publishedAt: new Date('2026-11-30T12:00:00Z') as unknown as string,
        },
      })
      await writer.documents.publish({ documents: [{ id: 'ada' }, { id: 'hello' }] })

      const posts = await reader
        .from('post')
        .where({ publishedAt: { lte: new Date('2026-12-01T00:00:00Z') } })
        .select({ title: true, publishedAt: true, author: { name: true } })
        .orderBy('publishedAt', 'desc')
        .limit(10)
      expect(posts).toEqual([
        { title: 'Hello', publishedAt: '2026-11-30T12:00:00.000Z', author: { name: 'Ada' } },
      ])

      const german = await reader.from('post').locale('de').select({ summary: true }).first()
      expect(german).toEqual({ summary: 'Hallo' })
      expect(await reader.from('post').count()).toBe(1)
      expect(await reader.from('post').byId('nope')).toBeNull()

      const current = await reader.documents.get({ id: 'hello' })
      expect(current.document).toMatchObject({ _id: 'hello', title: 'Hello' })

      const patched = await writer.documents.patch<'post'>({
        id: 'hello',
        ifRev: current.document!._rev,
        patch: [
          { set: { path: ['title'], value: 'Hello again', expect: 'Hello' } },
          { insert: { path: ['tags'], value: 'news' } },
        ],
      })
      expect(patched.document.title).toBe('Hello again')
      expect(patched.document.tags).toEqual(['intro', 'news'])

      // The draft is not public until it is published.
      expect(await reader.from('post').select({ title: true })).toEqual([{ title: 'Hello' }])
      expect(await writer.from('post').perspective('draft').select({ title: true })).toEqual([
        { title: 'Hello again', _status: 'draft' },
      ])
      const draft = await writer.documents.get<'post'>({ id: 'hello', perspective: 'draft' })
      expect(draft.document?.title).toBe('Hello again')
    })

    it('reads singletons, localised by field and by document', async () => {
      open = make()
      const { writer, reader } = open
      await writer.documents.create({
        type: 'settings',
        document: { siteName: 'Vandra', tagline: { en: 'Content', de: 'Inhalt' } },
      })
      await writer.documents.create({ type: 'homepage', locale: 'en', document: { heading: 'Welcome' } })
      await writer.documents.publish({ documents: [{ id: 'settings' }, { id: 'homepage-en' }] })

      expect(await reader.singleton('settings').select({ siteName: true })).toEqual({ siteName: 'Vandra' })
      expect(await reader.singleton('settings', 'de').select({ tagline: true })).toEqual({
        tagline: 'Inhalt',
      })
      // No German homepage: the fallback chain ends at the default locale.
      expect(await reader.singleton('homepage', 'de').select({ heading: true, _locale: true })).toEqual({
        heading: 'Welcome',
        _locale: 'en',
      })
      expect(await reader.singleton('homepage', 'de', { fallback: false })).toBeNull()

      // The client's default locale applies to singletons and queries alike.
      const { german } = open
      expect(await german.singleton('homepage').select({ heading: true })).toEqual({ heading: 'Welcome' })
      expect(await german.singleton('settings').select({ tagline: true })).toEqual({ tagline: 'Inhalt' })
    })

    it('uploads files as bytes, as a stream and as base64, and resolves them in queries', async () => {
      open = make()
      const { writer, reader } = open
      const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
      const up = await writer.assets.upload({
        filename: 'logo.svg',
        mimeType: 'image/svg+xml',
        body: bytes,
        fields: { alt: 'Logo' },
      })
      expect(up.asset).toMatchObject({ _type: 'vandra.asset', filename: 'logo.svg', alt: 'Logo' })
      expect(up.existing).toBe(false)
      const again = await writer.assets.upload({
        filename: 'logo.svg',
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes)
            controller.close()
          },
        }),
      })
      expect(again).toMatchObject({ existing: true, asset: { _id: up.asset._id } })
      const small = await writer.assets.upload({ filename: 'a.txt', base64: btoa('hello') })
      expect(small.asset.size).toBe(5)

      await writer.documents.create({
        type: 'person',
        id: 'ada',
        document: { name: 'Ada', photo: { _ref: up.asset._id } },
      })
      await writer.documents.publish({ documents: [{ id: 'ada' }] })
      const ada = await reader.from('person').select({ photo: true }).first()
      expect(ada?.photo).toMatchObject({
        _ref: up.asset._id,
        url: up.url,
        mimeType: 'image/svg+xml',
        alt: 'Logo',
      })
      expect((await reader.assets.get({ id: up.asset._id })).url).toBe(up.url)
    })

    it('runs the schema and system operations', async () => {
      open = make()
      const { writer, reader } = open
      const manifest = await writer.schema.get()
      expect(manifest.types.map((type) => type.name)).toContain('post')
      expect((await writer.system.capabilities()).capabilities.drafts).toBe(true)
      expect((await reader.system.info()).actor).toMatchObject({ anonymous: true })
      expect((await writer.call('system.info', {})).actor.id).toBe(editor.id)
    })

    it('reports errors in the structured shape', async () => {
      open = make()
      const { writer, reader } = open
      const refused = await reader
        .from('post')
        .perspective('draft')
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(isVandraError(refused)).toBe(true)
      expect(refused).toMatchObject({ code: 'unauthenticated' })

      await expect(
        writer.documents.create({
          type: 'post',
          document: { title: 'x', slug: 'x', author: { _ref: 'nobody' } },
        }),
      ).rejects.toMatchObject({ code: 'validation' })
      await expect(writer.call('nothing.here', {})).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        // @ts-expect-error not a field of post
        writer.from('post').where({ nme: 'x' }),
      ).rejects.toMatchObject({ code: 'invalid_query', path: ['where', 'nme'] })
    })
  })
