import type { Path, StoredDocument } from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { createDemo, schema } from '../app/demo.js'
import {
  createApi,
  createCoreAdapter,
  createHttpAdapter,
  DocumentSession,
  type StudioAdapter,
} from '../src/index.js'
import { KeptDocuments, keptKey } from '../src/kept.js'
import { setStep } from '../src/model.js'
import { sameContent } from '../src/session.js'

const paragraph = (key: string, text: string) => ({
  _key: key,
  _type: 'block',
  style: 'normal',
  markDefs: [],
  children: [{ _key: `${key}s`, _type: 'span', text, marks: [] }],
})
const list = (keys: string) => [...keys].map((key) => paragraph(key, key))
const textAt = (key: string): Path => ['body', { _key: key }, 'children', { _key: `${key}s` }, 'text']
const texts = (from: Record<string, unknown>) =>
  (from.body as Array<ReturnType<typeof paragraph>>).map((item) => item.children[0]?.text)

async function setup(options: { drafts?: boolean } = {}) {
  const { core } = await createDemo(options)
  const adapter = createCoreAdapter(core)
  const api = createApi(adapter)
  const drafts = options.drafts ?? true
  const open = async (id: string) => {
    const session = new DocumentSession({ api, id, drafts, debounceMs: 5 })
    await session.load()
    return session
  }
  const stored = async (id: string, perspective: 'draft' | 'published' = 'draft') =>
    (await api['documents.get']({ id, perspective })).document as StoredDocument | null
  return { api, open, stored, drafts }
}

const doc = (session: DocumentSession) => session.getState().doc as StoredDocument

describe('a document session on a store with drafts', () => {
  it('loads the working copy and what is left before publishing', async () => {
    const { open } = await setup()
    const published = await open('hello-world')
    expect(published.getState()).toMatchObject({
      status: 'ready',
      hasDraft: false,
      hasPublished: true,
      save: 'saved',
      issues: [],
    })
    const draft = await open('second-post')
    expect(draft.getState()).toMatchObject({ hasDraft: true, hasPublished: false })
    expect(
      draft
        .getState()
        .issues.map((issue) => issue.path.join('.'))
        .sort(),
    ).toEqual(['author', 'slug'])
    expect((await open('nothing-here')).getState().status).toBe('missing')
  })

  it('shows a change at once and saves it to the draft, leaving the published copy', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    session.change(setStep(doc(session), ['title'], 'Hello again'))
    expect(doc(session).title).toBe('Hello again')
    expect(session.getState().save).toBe('unsaved')
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'saved', hasDraft: true, hasPublished: true })
    expect((await stored('hello-world'))?.title).toBe('Hello again')
    expect((await stored('hello-world', 'published'))?.title).toBe('Hello, world')
  })

  it('drops a draft that has come back to the published copy, so it is not a change', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    session.change(setStep(doc(session), ['title'], 'Hello, world!'))
    await session.flush()
    expect(session.getState()).toMatchObject({ hasDraft: true })
    session.change(setStep(doc(session), ['title'], 'Hello, world'))
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'saved', hasDraft: false, hasPublished: true })
    expect((await stored('hello-world'))?._status).toBe('published')
    // The next change starts a draft again, on top of the published copy.
    session.change(setStep(doc(session), ['excerpt'], 'Changed'))
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'saved', hasDraft: true })
    expect((await stored('hello-world'))?.excerpt).toBe('Changed')
  })

  it('treats an emptied field as one never filled', () => {
    expect(sameContent({ _rev: 'a', title: 'T', excerpt: '' }, { _rev: 'b', title: 'T' })).toBe(true)
    expect(sameContent({ title: 'T', tags: ['a'] }, { tags: ['a'], title: 'T' })).toBe(true)
    expect(sameContent({ title: 'T' }, { title: 'U' })).toBe(false)
  })

  it('counts as unsaved while an input holds a change it has not reported yet', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    const editor = {}
    session.hold(editor)
    expect(session.getState().save).toBe('unsaved')
    expect(session.dirty).toBe(true)
    // Nothing else is read over the top of it meanwhile.
    const before = session.getState().epoch
    await session.refresh()
    expect(session.getState().epoch).toBe(before)
    session.change(setStep(doc(session), ['title'], 'Held, then told'))
    session.release(editor)
    expect(session.getState().save).toBe('unsaved')
    await session.flush()
    expect(session.getState().save).toBe('saved')
    expect((await stored('hello-world'))?.title).toBe('Held, then told')
    // A hold that comes to nothing goes back to saved, and a save does not hide one still held.
    session.hold(editor)
    session.release(editor)
    expect(session.getState().save).toBe('saved')
    session.change(setStep(doc(session), ['title'], 'Once more'))
    session.hold(editor)
    await session.flush()
    expect(session.getState().save).toBe('unsaved')
    session.release(editor)
    expect(session.getState().save).toBe('saved')
  })

  it('saves what an input still holds before an action on the document goes ahead', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    const editor = {}
    session.hold(editor)
    const ready = session.saveAll()
    setTimeout(() => {
      session.change(setStep(doc(session), ['title'], 'The last words'))
      session.release(editor)
    }, 20)
    expect(await ready).toBe(true)
    expect((await stored('hello-world'))?.title).toBe('The last words')
  })

  it('does not let an action go ahead when a held change never arrives', async () => {
    const { api } = await setup()
    const session = new DocumentSession({ api, id: 'hello-world', drafts: true, holdMs: 10 })
    await session.load()
    session.hold({})
    expect(await session.saveAll()).toBe(false)
  })

  it('keeps what was typed while a publish ran', async () => {
    const { api, open, stored } = await setup()
    const session = await open('hello-world')
    session.change(setStep(doc(session), ['title'], 'Going live'))
    await session.saveAll()
    await api['documents.publish']({ documents: [{ id: 'hello-world' }] })
    session.change(setStep(doc(session), ['title'], 'Going live, and on'))
    await session.reload()
    expect(session.getState()).toMatchObject({ save: 'saved', hasDraft: true, hasPublished: true })
    expect(doc(session).title).toBe('Going live, and on')
    expect((await stored('hello-world', 'published'))?.title).toBe('Going live')
    expect((await stored('hello-world'))?.title).toBe('Going live, and on')
  })

  it('keeps a document someone else unpublished when its text goes back to what was published', async () => {
    for (const refreshed of [false, true]) {
      const { api, open, stored } = await setup()
      const session = await open('hello-world')
      session.change(setStep(doc(session), ['title'], 'Hello, world!'))
      await session.flush()
      await api['documents.unpublish']({ id: 'hello-world', force: true })
      if (refreshed) {
        await session.refresh()
        expect(session.getState()).toMatchObject({ hasDraft: true, hasPublished: false })
      }
      session.change(setStep(doc(session), ['title'], 'Hello, world'))
      await session.flush()
      expect(session.getState()).toMatchObject({ save: 'saved', hasDraft: true, hasPublished: false })
      expect(await stored('hello-world')).toMatchObject({ title: 'Hello, world', _status: 'draft' })
    }
  })

  it('the server counts unpublished drafts without the uploads waiting to be used', async () => {
    const { api, open } = await setup()
    const count = async () =>
      (
        await api['documents.query']({
          from: ['post', 'page', 'person', 'settings'],
          perspective: 'draft',
          where: { _status: 'draft' },
          limit: 0,
          count: true,
        })
      ).count
    const start = (await count()) ?? 0
    const session = await open('hello-world')
    session.change(setStep(doc(session), ['title'], 'A draft now'))
    await session.flush()
    expect(await count()).toBe(start + 1)
  })

  it('saves by itself after a pause, in one request for a run of typing', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    for (const title of ['H', 'He', 'Hey']) session.change(setStep(doc(session), ['title'], title))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(session.getState().save).toBe('saved')
    expect((await stored('hello-world'))?.title).toBe('Hey')
  })

  it('keeps changes made while a save is under way', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    session.change(setStep(doc(session), ['title'], 'First'))
    const saving = session.flush()
    session.change(setStep(doc(session), ['excerpt'], 'Typed meanwhile'))
    await saving
    expect(session.getState().save).toBe('saved')
    expect(await stored('hello-world')).toMatchObject({ title: 'First', excerpt: 'Typed meanwhile' })
    expect(doc(session)).toMatchObject({ title: 'First', excerpt: 'Typed meanwhile' })
  })

  it('merges with a change someone else made to another field', async () => {
    const { open, stored, api } = await setup()
    const session = await open('ada')
    await api['documents.patch']({
      id: 'ada',
      patch: [{ set: { path: ['role'], value: 'Editor in chief' } }],
    })
    session.change(setStep(doc(session), ['name'], 'Ada, Countess of Lovelace'))
    await session.flush()
    expect(session.getState().save).toBe('saved')
    expect(await stored('ada')).toMatchObject({ name: 'Ada, Countess of Lovelace', role: 'Editor in chief' })
    // The editor now shows their change too.
    expect(doc(session).role).toBe('Editor in chief')
  })

  it('reports a conflict on the same field, writes nothing, and loads their version on request', async () => {
    const { open, stored, api } = await setup()
    const session = await open('ada')
    await api['documents.patch']({ id: 'ada', patch: [{ set: { path: ['role'], value: 'Theirs' } }] })
    session.change(setStep(doc(session), ['role'], 'Mine'))
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'failed', error: { code: 'conflict' } })
    expect((await stored('ada'))?.role).toBe('Theirs')
    // Further typing does not hammer the server while the conflict stands.
    session.change(setStep(doc(session), ['name'], 'Still typing'))
    await session.flush()
    expect((await stored('ada'))?.name).toBe('Ada Lovelace')
    await session.reload()
    expect(session.getState()).toMatchObject({ save: 'saved', doc: { role: 'Theirs', name: 'Ada Lovelace' } })
    expect(session.getState().error).toBeUndefined()
  })

  it('keeps a refused change and sends it again with the next one', async () => {
    const { open, stored } = await setup()
    const session = await open('hello-world')
    session.change([{ set: { path: ['status'], value: 'nonsense', expect: 'done' } }])
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'failed', error: { code: 'validation' } })
    expect((await stored('hello-world'))?.status).toBe('done')
    session.change(setStep(doc(session), ['status'], 'writing'))
    session.change(setStep(doc(session), ['title'], 'Fixed'))
    await session.flush()
    expect(session.getState().save).toBe('saved')
    expect(await stored('hello-world')).toMatchObject({ status: 'writing', title: 'Fixed' })
  })

  it('creates a new document with its first save, then patches it', async () => {
    const { api, stored } = await setup()
    const created: string[] = []
    const session = new DocumentSession({
      api,
      drafts: true,
      create: { type: 'post' },
      debounceMs: 5,
      onCreated: (id) => created.push(id),
    })
    expect(session.getState()).toMatchObject({ status: 'ready', isNew: true })
    session.change(setStep(doc(session), ['title'], 'Brand new'))
    const saving = session.flush()
    session.change(setStep(doc(session), ['slug'], 'brand-new'))
    await saving
    const id = session.documentId as string
    expect(created).toEqual([id])
    expect(session.getState()).toMatchObject({
      isNew: false,
      hasDraft: true,
      hasPublished: false,
      save: 'saved',
    })
    // The default from the schema arrived with the create.
    expect(await stored(id)).toMatchObject({ title: 'Brand new', slug: 'brand-new', status: 'idea' })
    expect(doc(session).status).toBe('idea')
    expect(session.getState().issues.map((issue) => issue.path.join('.'))).toEqual(['author'])
  })

  it('creates a translation-ready document in the chosen language', async () => {
    const { api, stored } = await setup()
    const session = new DocumentSession({ api, drafts: true, create: { type: 'page', locale: 'de' } })
    session.change(setStep(doc(session), ['title'], 'Preise'))
    await session.flush()
    expect(await stored(session.documentId as string)).toMatchObject({ _locale: 'de', title: 'Preise' })
  })

  it('only reads again for a change it has not seen', async () => {
    const { open, api } = await setup()
    const session = await open('ada')
    session.change(setStep(doc(session), ['role'], 'Mine'))
    await session.flush()
    const epoch = session.getState().epoch
    await session.refresh()
    expect(session.getState().epoch).toBe(epoch)
    await api['documents.patch']({ id: 'ada', patch: [{ set: { path: ['name'], value: 'Ada L.' } }] })
    await session.refresh()
    expect(doc(session).name).toBe('Ada L.')
    // The change is shown without starting inputs again.
    expect(session.getState().epoch).toBe(epoch)
  })
})

describe('a document session two people write to', () => {
  /** A session whose requests wait for `gate`, or fail while `offline`. */
  async function slow(id: string) {
    const { core } = await createDemo({})
    const direct = createCoreAdapter(core)
    const net = { offline: false, gate: undefined as Promise<void> | undefined }
    const adapter: StudioAdapter = {
      ...direct,
      async call(name, input) {
        if (net.offline) throw new TypeError('Failed to fetch')
        const answer = await direct.call(name, input)
        await net.gate
        return answer
      },
    }
    const other = createApi(direct)
    const session = new DocumentSession({ api: createApi(adapter), id, drafts: true, debounceMs: 5_000 })
    await session.load()
    const stored = async () =>
      (await other['documents.get']({ id, perspective: 'draft' })).document as StoredDocument
    return { session, other, net, stored }
  }
  const held = () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    return { gate, open }
  }

  it('keeps what is typed while another person’s change is read', async () => {
    const { session, other, net, stored } = await slow('ada')
    await other['documents.patch']({ id: 'ada', patch: [{ set: { path: ['role'], value: 'Theirs' } }] })
    const { gate, open } = held()
    net.gate = gate
    const reading = session.refresh()
    session.change(setStep(doc(session), ['name'], 'Typed meanwhile'))
    open()
    net.gate = undefined
    await reading
    expect(doc(session).name).toBe('Typed meanwhile')
    await session.flush()
    expect(await stored()).toMatchObject({ name: 'Typed meanwhile', role: 'Theirs' })
    expect(doc(session)).toMatchObject({ name: 'Typed meanwhile', role: 'Theirs' })
  })

  it('reports a conflict, not an overwrite, for words typed before a merged change was seen', async () => {
    const { session, other, net, stored } = await slow('ada')
    const before = doc(session)
    session.change(setStep(before, ['role'], 'Mine'))
    await other['documents.patch']({ id: 'ada', patch: [{ set: { path: ['name'], value: 'Theirs' } }] })
    const { gate, open } = held()
    net.gate = gate
    const saving = session.flush()
    await new Promise((resolve) => setTimeout(resolve, 10))
    // Typed while the save that brings their change back is under way.
    session.change(setStep(doc(session), ['name'], 'Mine too'))
    open()
    net.gate = undefined
    await saving
    expect(session.getState().error?.code).toBe('conflict')
    expect((await stored()).name).toBe('Theirs')
    expect(doc(session).name).toBe('Mine too')
  })

  it('puts back an item they removed when "mine" is kept for something in it', async () => {
    const { session, other, stored } = await slow('hello-world')
    session.change(setStep(doc(session), ['body'], list('abc')))
    await session.flush()
    const removeB = () =>
      other['documents.patch']({ id: 'hello-world', patch: [{ remove: { path: ['body'], key: 'b' } }] })
    await removeB()
    session.change([
      ...setStep(doc(session), textAt('b'), 'b, by me'),
      { insert: { path: ['body'], after: 'b', value: paragraph('d', 'after b') } },
      ...setStep(doc(session), ['title'], 'Mine'),
    ])
    await session.flush()
    expect(session.getState().error?.code).toBe('conflict')
    await session.resolveConflict(() => 'mine')
    expect(session.getState()).toMatchObject({ save: 'saved' })
    expect(texts(await stored())).toEqual(['a', 'b, by me', 'after b', 'c'])
    expect((await stored()).title).toBe('Mine')
    expect(texts(doc(session))).toEqual(['a', 'b, by me', 'after b', 'c'])

    // Theirs stays the choice to let it go.
    await removeB()
    session.change(setStep(doc(session), textAt('b'), 'again'))
    await session.flush()
    await session.resolveConflict(() => 'theirs')
    expect(texts(await stored())).toEqual(['a', 'after b', 'c'])
  })

  it('keeps "mine" when they removed the item and put it back while the choice was open', async () => {
    const { session, other, stored } = await slow('hello-world')
    await other['documents.patch']({
      id: 'hello-world',
      patch: [{ set: { path: ['body'], value: list('ab') } }],
    })
    await session.refresh()
    await other['documents.patch']({ id: 'hello-world', patch: [{ remove: { path: ['body'], key: 'b' } }] })
    session.change(setStep(doc(session), textAt('b'), 'b, by me'))
    await session.flush()
    await other['documents.patch']({
      id: 'hello-world',
      patch: [{ insert: { path: ['body'], after: 'a', value: paragraph('b', 'b') } }],
    })
    await session.resolveConflict(() => 'mine')
    // They have changed it since, so the choice is asked again.
    expect(session.conflict?.paths).toEqual([['body', { _key: 'b' }]])
    await session.resolveConflict(() => 'mine')
    expect(session.getState().save).toBe('saved')
    expect(texts(await stored())).toEqual(['a', 'b, by me'])
  })

  it('keeps new items when "theirs" is kept for another item of the list', async () => {
    const { session, other, stored } = await slow('hello-world')
    await other['documents.patch']({
      id: 'hello-world',
      patch: [{ set: { path: ['body'], value: list('abc') } }],
    })
    await session.refresh()
    await other['documents.patch']({
      id: 'hello-world',
      patch: [{ set: { path: textAt('a'), value: 'a, by them' } }, { remove: { path: ['body'], key: 'b' } }],
    })
    session.change([
      ...setStep(doc(session), textAt('a'), 'a, by me'),
      { insert: { path: ['body'], after: 'b', value: paragraph('d', 'after b') } },
      { insert: { path: ['body'], after: 'c', value: paragraph('e', 'after c') } },
    ])
    await session.flush()
    await session.resolveConflict(() => 'theirs')
    expect(session.getState().save).toBe('saved')
    expect(texts(await stored())).toEqual(['a, by them', 'after b', 'c', 'after c'])
  })

  it('takes a change it had to wait with once an input lets go', async () => {
    const { session, other } = await slow('ada')
    const input = {}
    session.hold(input)
    await other['documents.patch']({ id: 'ada', patch: [{ set: { path: ['name'], value: 'Theirs' } }] })
    await session.refresh()
    expect(doc(session).name).not.toBe('Theirs')
    session.release(input)
    await expect.poll(() => doc(session).name).toBe('Theirs')
  })

  it('keeps a document that was left while its save failed, and saves it later', async () => {
    const { session, net, stored } = await slow('ada')
    const kept = new KeptDocuments()
    const key = keptKey('me', 'ada', '')
    const entry = { key, session, route: '/doc/ada', title: 'Ada', actor: 'me' }
    net.offline = true
    session.change(setStep(doc(session), ['name'], 'Written offline'))
    kept.leave(entry)
    await expect.poll(() => kept.getSnapshot()).toEqual([entry])
    expect(kept.find(key)).toBe(session)
    expect(kept.find(keptKey('someone else', 'ada', ''))).toBeUndefined()
    net.offline = false
    // Never sent for anyone but the person who typed it.
    kept.retry('someone else')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await stored()).name).not.toBe('Written offline')
    kept.retry('me')
    await expect.poll(() => kept.getSnapshot()).toEqual([])
    expect((await stored()).name).toBe('Written offline')
  })

  it('does not list a document left while its last save is still under way', async () => {
    const { session, net, stored } = await slow('ada')
    const kept = new KeptDocuments()
    const { gate, open } = held()
    net.gate = gate
    session.change(setStep(doc(session), ['name'], 'On its way'))
    void session.flush()
    kept.leave({ key: keptKey('me', 'ada', ''), session, route: '/doc/ada', title: 'Ada', actor: 'me' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(kept.getSnapshot()).toEqual([])
    open()
    await expect.poll(() => kept.find(keptKey('me', 'ada', ''))).toBeUndefined()
    expect(kept.getSnapshot()).toEqual([])
    expect((await stored()).name).toBe('On its way')
  })

  it('lets go of a kept document that is opened again or discarded', async () => {
    const { session, net, stored } = await slow('ada')
    const kept = new KeptDocuments()
    const entry = { key: keptKey('me', 'ada', ''), session, route: '/doc/ada', title: 'Ada', actor: 'me' }
    net.offline = true
    session.change(setStep(doc(session), ['name'], 'Written offline'))
    kept.leave(entry)
    await expect.poll(() => kept.getSnapshot().length).toBe(1)
    expect(kept.claim(session)).toBe(true)
    expect(kept.claim(session)).toBe(false)
    expect(kept.getSnapshot()).toEqual([])
    kept.leave(entry)
    await expect.poll(() => kept.getSnapshot().length).toBe(1)
    kept.discard(entry)
    expect(session.dirty).toBe(false)
    net.offline = false
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await stored()).name).not.toBe('Written offline')
  })
})

describe('a document session on a store without drafts', () => {
  it('writes nothing until asked, and then writes live', async () => {
    const { open, stored } = await setup({ drafts: false })
    const session = await open('grace')
    expect(session.getState()).toMatchObject({ hasDraft: false, hasPublished: true })
    session.change(setStep(doc(session), ['role'], 'Programmer'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect((await stored('grace', 'published'))?.role).toBe('Writer')
    await session.flush()
    expect((await stored('grace', 'published'))?.role).toBe('Programmer')
  })

  it('a new document must be complete to be created', async () => {
    const { api, stored } = await setup({ drafts: false })
    const session = new DocumentSession({ api, drafts: false, create: { type: 'person' } })
    session.change(setStep(doc(session), ['role'], 'Intern'))
    await session.flush()
    expect(session.getState()).toMatchObject({ isNew: true, save: 'failed', error: { code: 'validation' } })
    session.change(setStep(doc(session), ['name'], 'Linus'))
    await session.flush()
    expect(session.getState()).toMatchObject({ isNew: false, save: 'saved' })
    expect(await stored(session.documentId as string, 'published')).toMatchObject({
      name: 'Linus',
      role: 'Intern',
    })
  })
})

describe('the same session over HTTP', () => {
  function overHttp(): StudioAdapter {
    const handler = createHandler({ schema, store: memoryStore() }, { mode: 'local' })
    return createHttpAdapter({
      url: 'http://localhost:4321',
      fetch: (input, init) => handler(new Request(input, init)),
    })
  }

  it('creates, patches, publishes and reports errors in the same shape', async () => {
    const api = createApi(overHttp())
    expect((await api['system.info']({})).actor.anonymous).toBe(false)
    expect((await api['schema.get']({})).types.map((type) => type.name)).toContain('post')

    const session = new DocumentSession({ api, drafts: true, create: { type: 'person' } })
    session.change(setStep(doc(session), ['name'], 'Over the wire'))
    await session.flush()
    const id = session.documentId as string
    session.change(setStep(doc(session), ['role'], 'Tester'))
    await session.flush()
    expect(session.getState().save).toBe('saved')
    await api['documents.publish']({ documents: [{ id }] })
    expect((await api['documents.get']({ id })).document).toMatchObject({
      name: 'Over the wire',
      role: 'Tester',
    })

    const list = await api['documents.query']({
      from: 'person',
      perspective: 'draft',
      raw: true,
      count: true,
    })
    expect(list.count).toBe(1)

    await api['documents.patch']({ id, patch: [{ set: { path: ['role'], value: 'Theirs' } }] })
    session.change(setStep(doc(session), ['role'], 'Mine'))
    await session.flush()
    expect(session.getState()).toMatchObject({ save: 'failed', error: { code: 'conflict' } })
    await expect(api['documents.publish']({ documents: [{ id: 'nothing-here' }] })).rejects.toMatchObject({
      name: 'StudioError',
      code: 'not_found',
    })
  })
})
