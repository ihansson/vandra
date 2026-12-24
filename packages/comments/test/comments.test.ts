import {
  type AccessPolicy,
  type Actor,
  type CommittedEvent,
  createHost,
  defaultAccess,
  definePlugin,
  defineSchema,
  defineType,
  f,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { comments, fieldGone, mentionFilter, newMentions, THREAD_TYPE } from '../src/index.js'
import { commentsSchema } from '../src/schema.js'
import { cleanText, mentionsOf, parseText, pathKey } from '../src/text.js'

const post = defineType({
  name: 'post',
  fields: {
    title: f.string().required(),
    body: f.array(f.object({ caption: f.string() })),
    meta: f.object({ summary: f.string() }),
  },
})
const secret = defineType({ name: 'secret', fields: { title: f.string() } })
const schema = defineSchema({ types: [post, secret], plugins: [commentsSchema()] })
const ada: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }
const ben: Actor = { id: 'github:2', kind: 'person', name: 'Ben', claims: {} }
/** May read drafts and comment, but not change anything. */
const cleo: Actor = { id: 'github:3', kind: 'person', name: 'Cleo', claims: {} }
const reader: Actor = { id: 'token:read', kind: 'agent', claims: { scope: 'read' } }

/** Cleo may not write; nobody but Ada reads `secret`. */
const rules: AccessPolicy = {
  permits: (actor, permission) =>
    defaultAccess().permits!(actor, permission) &&
    (actor.id !== cleo.id || permission === 'documents.read' || permission === 'documents.readDrafts'),
  read: (actor, type) => type !== 'secret' || actor.id === ada.id,
}

function setup(options: { drafts?: boolean } = {}) {
  const store = memoryStore({ capabilities: { drafts: options.drafts ?? true } })
  const committed: CommittedEvent[] = []
  const host = createHost(
    {
      schema,
      store,
      plugins: [
        comments(),
        definePlugin({ name: 'rules', access: rules }),
        definePlugin({
          name: 'listener',
          hooks: { committed: async (event) => void committed.push(event) },
        }),
      ],
    },
    { mode: 'local' },
  )
  const call = <T = any>(name: string, input: unknown, actor: Actor = ada) =>
    host.core.call(name, input, { actor }) as Promise<T>
  return { host, store, call, committed }
}

async function withPost(t: ReturnType<typeof setup>, id = 'hello') {
  await t.call('documents.create', {
    type: 'post',
    id,
    document: { title: 'Hello', body: [{ _key: 'a1', caption: 'One' }] },
  })
}

describe('comments on a document', () => {
  it('starts a thread, replies and lists it', async () => {
    const t = setup()
    await withPost(t)
    const { thread } = await t.call('comments.add', { document: 'hello', text: '  Looks good  ' })
    expect(thread).toMatchObject({
      document: 'hello',
      detached: false,
      resolved: false,
      messages: [{ author: { id: 'github:1', name: 'Ada' }, text: 'Looks good', mentions: [] }],
    })
    expect(thread.field).toBeUndefined()
    await t.call('comments.reply', { thread: thread.id, text: 'Thanks' }, ben)
    const { threads } = await t.call('comments.list', { document: 'hello' }, cleo)
    expect(threads).toHaveLength(1)
    expect(threads[0].messages.map((m: { text: string }) => m.text)).toEqual(['Looks good', 'Thanks'])
  })

  it('keeps a thread on a field, with array keys, and finds it detached when the item goes', async () => {
    const t = setup()
    await withPost(t)
    const field = ['body', { _key: 'a1' }, 'caption']
    const { thread } = await t.call('comments.add', { document: 'hello', field, text: 'Shorter?' })
    expect(thread.field).toEqual(field)
    await t.call('documents.patch', {
      id: 'hello',
      patch: [{ set: { path: ['body'], value: [] } }],
    })
    const { threads } = await t.call('comments.list', { document: 'hello' })
    expect(threads[0]).toMatchObject({ id: thread.id, detached: true, field })
  })

  it('refuses a field the document does not have', async () => {
    const t = setup()
    await withPost(t)
    await expect(
      t.call('comments.add', { document: 'hello', field: ['nope'], text: 'Hm' }),
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      t.call('comments.add', { document: 'hello', field: [{ nope: 1 }], text: 'Hm' }),
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('is not content: no history, no draft, nothing in queries', async () => {
    const t = setup()
    await withPost(t)
    const before = await t.call('documents.get', { id: 'hello', perspective: 'draft' })
    const { thread } = await t.call('comments.add', { document: 'hello', text: 'Note' })
    const after = await t.call('documents.get', { id: 'hello', perspective: 'draft' })
    expect(after.document._rev).toBe(before.document._rev)
    const history = await t.call('documents.history', { id: 'hello' })
    expect(
      history.entries.every((entry: { operation: string }) => !entry.operation.startsWith('comments.')),
    ).toBe(true)
    await expect(
      t.call('documents.query', { from: THREAD_TYPE, perspective: 'published' }),
    ).resolves.toMatchObject({ items: [] })
    expect((await t.call('documents.get', { id: thread.id, perspective: 'published' })).document).toBeNull()
    const [draft] = await t.store.get([thread.id], { perspective: 'draft' })
    expect(draft).toBeNull()
  })

  it('works on a store without drafts', async () => {
    const t = setup({ drafts: false })
    await t.call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hello' } })
    await t.call('comments.add', { document: 'hello', text: 'Fine' })
    expect((await t.call('comments.list', { document: 'hello' })).threads).toHaveLength(1)
  })
})

describe('who may read and write comments', () => {
  it('needs what reading the draft needs', async () => {
    const t = setup()
    await withPost(t)
    await t.call('comments.add', { document: 'hello', text: 'Draft only' })
    await expect(t.call('comments.list', { document: 'hello' }, reader)).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(t.call('comments.add', { document: 'hello', text: 'Me too' }, reader)).rejects.toMatchObject(
      {
        code: 'forbidden',
      },
    )
  })

  it('says a document you cannot read has no comments, as one that is not there', async () => {
    const t = setup()
    await t.call('documents.create', { type: 'secret', id: 'hidden', document: { title: 'Shh' } })
    const { thread } = await t.call('comments.add', { document: 'hidden', text: 'Private' })
    const hidden = t.call('comments.list', { document: 'hidden' }, ben)
    await expect(hidden).rejects.toMatchObject({ code: 'not_found' })
    const missing = t.call('comments.list', { document: 'nothing' }, ben)
    await expect(missing).rejects.toMatchObject({ code: 'not_found' })
    expect((await hidden.catch((e) => e)).message).toBe('There is no document "hidden" you can read.')
    await expect(t.call('comments.reply', { thread: thread.id, text: 'Hi' }, ben)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('lets only the author edit a message', async () => {
    const t = setup()
    await withPost(t)
    const { thread } = await t.call('comments.add', { document: 'hello', text: 'Typo heer' })
    const key = thread.messages[0].key
    await expect(
      t.call('comments.edit', { thread: thread.id, message: key, text: 'Fixed' }, ben),
    ).rejects.toMatchObject({ code: 'forbidden' })
    const edited = await t.call('comments.edit', { thread: thread.id, message: key, text: 'Typo here' })
    expect(edited.thread.messages[0]).toMatchObject({ key, text: 'Typo here' })
    expect(edited.thread.messages[0].editedAt).toBeTypeOf('string')
  })

  it('lets whoever may write the document resolve a thread, and a reply opens it again', async () => {
    const t = setup()
    await withPost(t)
    const { thread } = await t.call('comments.add', { document: 'hello', text: 'Fix this' }, cleo)
    await expect(t.call('comments.resolve', { thread: thread.id }, cleo)).rejects.toMatchObject({
      code: 'forbidden',
    })
    const resolved = await t.call('comments.resolve', { thread: thread.id }, ben)
    expect(resolved.thread).toMatchObject({ resolved: true, resolvedBy: { id: ben.id, name: 'Ben' } })
    expect((await t.call('comments.list', { document: 'hello', resolved: false })).threads).toHaveLength(0)
    const replied = await t.call('comments.reply', { thread: thread.id, text: 'Not quite' }, cleo)
    expect(replied.thread.resolved).toBe(false)
    expect(replied.thread.resolvedBy).toBeUndefined()
    const again = await t.call('comments.resolve', { thread: thread.id }, ada)
    const reopened = await t.call('comments.resolve', { thread: thread.id, resolved: false }, ada)
    expect(again.thread.resolved).toBe(true)
    expect(reopened.thread.resolved).toBe(false)
  })

  it('takes a document’s comments away when the document goes, not when only its draft does', async () => {
    const t = setup()
    await withPost(t)
    await t.call('documents.publish', { documents: [{ id: 'hello' }] })
    await t.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'New' } }] })
    const { thread } = await t.call('comments.add', { document: 'hello', text: 'Kept' })
    await t.call('documents.discardDraft', { id: 'hello' })
    expect((await t.call('comments.list', { document: 'hello' })).threads).toHaveLength(1)
    await t.call('documents.delete', { id: 'hello' })
    const [left] = await t.store.get([thread.id], { perspective: 'published' })
    expect(left).toBeNull()
  })
})

describe('text and mentions', () => {
  it('keeps plain text, mentions and nothing else', async () => {
    const t = setup()
    await withPost(t)
    await expect(t.call('comments.add', { document: 'hello', text: '   ' })).rejects.toMatchObject({
      code: 'validation',
    })
    const { thread } = await t.call('comments.add', {
      document: 'hello',
      text: 'Ask <@github:2> and <@github:3>, not <b>bold</b>\r\nok\u0007',
    })
    expect(thread.messages[0].text).toBe('Ask <@github:2> and <@github:3>, not <b>bold</b>\nok')
    expect(thread.messages[0].mentions).toEqual(['github:2', 'github:3'])
    const many = Array.from({ length: 21 }, (_, i) => `<@p:${i}>`).join(' ')
    await expect(t.call('comments.add', { document: 'hello', text: many })).rejects.toMatchObject({
      code: 'validation',
    })
  })

  it('splits text into words, mentions and checked links', () => {
    expect(mentionsOf('<@a> <@b> <@a>')).toEqual(['a', 'b'])
    expect(cleanText('\u0000 x \u2028')).toBe('x')
    expect(parseText('Hi <@a>, see https://example.com/x. And javascript:alert(1)')).toEqual([
      { kind: 'text', text: 'Hi ' },
      { kind: 'mention', actor: 'a' },
      { kind: 'text', text: ', see ' },
      { kind: 'link', href: 'https://example.com/x' },
      { kind: 'text', text: '. And javascript:alert(1)' },
    ])
    expect(parseText('http://x.test', () => false)).toEqual([{ kind: 'text', text: 'http://x.test' }])
    expect(pathKey(['body', { _key: 'a' }, 'caption'])).toBe('.body[a].caption')
  })

  it('raises a committed event that names who is newly mentioned', async () => {
    const t = setup()
    await withPost(t)
    const { thread } = await t.call('comments.add', { document: 'hello', text: 'Hi <@github:2>' })
    const created = t.committed.find((event) => event.documentType === THREAD_TYPE)!
    expect(created.type).toBe('document.created')
    expect(newMentions(created)).toMatchObject([
      { actor: 'github:2', by: 'github:1', thread: thread.id, document: 'hello', text: 'Hi <@github:2>' },
    ])
    t.committed.length = 0
    await t.call('comments.reply', { thread: thread.id, text: 'Thanks, nothing to add' }, ben)
    expect(t.committed.filter(mentionFilter)).toHaveLength(0)
    await t.call('comments.edit', {
      thread: thread.id,
      message: thread.messages[0].key,
      text: 'Hi <@github:2> and <@github:3>, and me <@github:1>',
    })
    const mentioned = t.committed.flatMap(newMentions).map((one) => one.actor)
    expect(mentioned).toEqual(['github:3'])
  })

  it('tells change listeners about the document, marked as something kept about it', async () => {
    const t = setup()
    await withPost(t)
    const heard: Array<[string[], unknown]> = []
    const stop = t.host.core.changes((ids, change) => heard.push([ids, change]))
    await t.call('comments.add', { document: 'hello', text: 'Live' })
    stop()
    expect(
      heard.some(([ids, change]) => ids.includes('hello') && (change as { about?: boolean })?.about),
    ).toBe(true)
  })
})

describe('fieldGone', () => {
  const manifest = {
    name: 'post',
    singleton: false,
    localized: false,
    fields: {
      title: { kind: 'string' as const, localized: true as const },
      body: {
        kind: 'array' as const,
        of: { kind: 'object' as const, fields: { caption: { kind: 'string' as const } } },
      },
      link: { kind: 'reference' as const },
    },
  } as never
  it('answers only when it is sure', () => {
    const doc = { body: [{ _key: 'a', caption: 'x' }] }
    expect(fieldGone(manifest, doc, ['title'])).toBe(false)
    expect(fieldGone(manifest, doc, ['title', 'sv'])).toBe(false)
    expect(fieldGone(manifest, doc, ['gone'])).toBe(true)
    expect(fieldGone(manifest, doc, ['body', { _key: 'a' }, 'caption'])).toBe(false)
    expect(fieldGone(manifest, doc, ['body', { _key: 'b' }, 'caption'])).toBe(true)
    expect(fieldGone(manifest, doc, ['body', { _key: 'a' }, 'nope'])).toBe(true)
    expect(fieldGone(manifest, doc, ['link', 'anything'])).toBe(false)
    expect(fieldGone(undefined, doc, ['title'])).toBe(true)
  })
})
