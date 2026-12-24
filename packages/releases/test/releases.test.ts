import {
  type AccessPolicy,
  type Actor,
  createHost,
  type DocumentStore,
  definePlugin,
  defineSchema,
  defineType,
  f,
  type ServerPlugin,
} from '@vandracms/core'
import { schedule } from '@vandracms/schedule'
import { scheduleSchema } from '@vandracms/schedule/schema'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { MAX_DOCUMENTS, RELEASE_TYPE, releases } from '../src/index.js'
import { releasesSchema } from '../src/schema.js'

const person = defineType({ name: 'person', fields: { name: f.string().required() } })
const post = defineType({
  name: 'post',
  fields: { title: f.string().required(), slug: f.string(), author: f.reference('person').required() },
})
const page = defineType({
  name: 'page',
  fields: { title: f.string().required(), slug: f.string(), featured: f.reference('post') },
})
const schema = defineSchema({
  types: [person, post, page],
  plugins: [releasesSchema(), scheduleSchema()],
})
const ada: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }
const ben: Actor = { id: 'github:2', kind: 'person', name: 'Ben', claims: {} }
const cron: Actor = { id: 'token:cron', kind: 'agent', claims: { scope: 'write' } }
const START = Date.parse('2026-12-15T10:00:00.000Z')
const SECRET = 'a-preview-secret-of-at-least-32-characters'

interface Options {
  access?: AccessPolicy[]
  scheduling?: boolean
  store?: (inner: DocumentStore) => DocumentStore
  transactions?: boolean
}

function setup(options: Options = {}) {
  let now = START
  const clock = () => now
  const inner = memoryStore({ capabilities: { transactions: options.transactions ?? true } })
  const store = options.store ? options.store(inner) : inner
  const plugins: ServerPlugin[] = [
    releases({ now: clock }),
    ...(options.scheduling === false ? [] : [schedule({ timer: false, now: clock })]),
    ...(options.access ?? []).map((policy, index) =>
      definePlugin({ name: `test-access-${index}`, access: policy }),
    ),
  ]
  const host = createHost(
    {
      schema,
      store,
      plugins,
      preview: {
        secret: SECRET,
        origin: 'https://site.example',
        urls: { post: (doc) => (doc.slug ? `/blog/${doc.slug}` : null), page: (doc) => `/${doc.slug ?? ''}` },
      },
    },
    { mode: 'local', now: () => now },
  )
  const call = <T = any>(name: string, input: unknown, actor: Actor = ada) =>
    host.core.call(name, input, { actor }) as Promise<T>
  const fail = async (name: string, input: unknown, actor: Actor = ada) => {
    try {
      await call(name, input, actor)
    } catch (error) {
      return error as { code: string; message: string; details?: Record<string, unknown> }
    }
    throw new Error(`${name} did not fail`)
  }
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
  const advance = (minutes: number) => {
    now += minutes * 60_000
  }
  const published = async (id: string) =>
    (
      await call<{ document: Record<string, unknown> | null }>('documents.get', {
        id,
        perspective: 'published',
      })
    ).document
  /** A person, a post by them and a page that features the post: three new drafts that reference each other. */
  const launch = async () => {
    await call('documents.create', { type: 'person', id: 'grace', document: { name: 'Grace' } })
    await call('documents.create', {
      type: 'post',
      id: 'hello',
      document: { title: 'Hello', slug: 'hello', author: { _ref: 'grace' } },
    })
    await call('documents.create', {
      type: 'page',
      id: 'home',
      document: { title: 'Home', slug: 'home', featured: { _ref: 'hello' } },
    })
  }
  return { host, inner, call, fail, at, advance, published, launch }
}

describe('building a release', () => {
  it('creates one, adds and removes documents, and lists it', async () => {
    const t = setup()
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: '  Spring   launch ',
      description: 'Everything for the launch.',
      documents: ['home'],
    })
    expect(release).toMatchObject({
      title: 'Spring launch',
      description: 'Everything for the launch.',
      state: 'open',
      documents: ['home'],
      createdBy: { id: 'github:1', name: 'Ada' },
    })
    expect(release.id).toMatch(/^release-/)

    const added = await t.call('releases.add', { id: release.id, documents: ['hello', 'grace', 'hello'] })
    expect(added.release.documents).toEqual(['home', 'hello', 'grace'])
    const removed = await t.call('releases.remove', { id: release.id, documents: ['grace'] })
    expect(removed.release.documents).toEqual(['home', 'hello'])

    const { releases: listed } = await t.call('releases.list', {})
    expect(listed.map((one: { id: string }) => one.id)).toEqual([release.id])
    expect((await t.call('releases.list', { document: 'hello' })).releases).toHaveLength(1)
    expect((await t.call('releases.list', { document: 'grace' })).releases).toHaveLength(0)

    const got = await t.call('releases.get', { id: release.id })
    expect(got.documents).toEqual([
      { id: 'home', type: 'page', change: 'new' },
      { id: 'hello', type: 'post', change: 'new' },
    ])
    expect(got.may).toEqual({ edit: true, publish: true, preview: true, schedule: true, archive: true })

    const renamed = await t.call('releases.update', { id: release.id, title: 'Launch', description: '' })
    expect(renamed.release.title).toBe('Launch')
    expect(renamed.release).not.toHaveProperty('description')
  })

  it('keeps a document in one open release at a time', async () => {
    const t = setup()
    await t.launch()
    const first = (await t.call('releases.create', { title: 'One', documents: ['hello'] })).release
    const error = await t.fail('releases.create', { title: 'Two', documents: ['hello'] })
    expect(error.code).toBe('conflict')
    expect(error.message).toContain('already in the release "One"')
    const second = (await t.call('releases.create', { title: 'Two' })).release
    expect((await t.fail('releases.add', { id: second.id, documents: ['hello'] })).code).toBe('conflict')
    // Given up, the first frees it.
    await t.call('releases.archive', { id: first.id })
    expect((await t.call('releases.add', { id: second.id, documents: ['hello'] })).release.documents).toEqual(
      ['hello'],
    )
  })

  it('refuses what is not there, what is too much, and what is closed', async () => {
    const t = setup()
    await t.launch()
    expect((await t.fail('releases.create', { title: 'X', documents: ['missing'] })).code).toBe('not_found')
    expect((await t.fail('releases.create', { title: '   ' })).code).toBe('validation')
    expect((await t.fail('releases.get', { id: 'release-nope' })).code).toBe('not_found')
    const { release } = await t.call('releases.create', { title: 'Big' })
    const many = Array.from({ length: MAX_DOCUMENTS }, (_, at) => `doc${at}`)
    for (const id of many) await t.call('documents.create', { type: 'person', id, document: { name: id } })
    await t.call('releases.add', { id: release.id, documents: many })
    expect((await t.fail('releases.add', { id: release.id, documents: ['hello'] })).message).toContain(
      `at most ${MAX_DOCUMENTS}`,
    )
    const archived = (await t.call('releases.archive', { id: release.id })).release
    expect(archived.state).toBe('archived')
    expect((await t.fail('releases.remove', { id: release.id, documents: ['doc1'] })).code).toBe('conflict')
  })

  it('keeps releases out of reach of the document operations', async () => {
    const t = setup()
    const { release } = await t.call('releases.create', { title: 'Hidden' })
    expect((await t.call('documents.get', { id: release.id, perspective: 'published' })).document).toBeNull()
    expect((await t.call('documents.query', { from: RELEASE_TYPE })).items).toEqual([])
  })
})

describe('publishing a release', () => {
  it('publishes three documents that reference each other, together', async () => {
    const t = setup()
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['home', 'hello', 'grace'],
    })
    // Alone, the page cannot go: the post it features is not published.
    expect((await t.call('releases.check', { id: release.id })).ready).toBe(true)
    const out = await t.call('releases.publish', { id: release.id }, ben)
    expect(out.published.map((one: { id: string }) => one.id).sort()).toEqual(['grace', 'hello', 'home'])
    expect(out.release).toMatchObject({
      state: 'published',
      publishedBy: { id: 'github:2', name: 'Ben' },
      publishedAt: '2026-12-15T10:00:00.000Z',
    })
    expect(await t.published('home')).toMatchObject({ title: 'Home' })
    expect((await t.fail('releases.publish', { id: release.id })).code).toBe('conflict')
    // Its documents are free again.
    await t.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Hi' } }] })
    await t.call('documents.publish', { documents: [{ id: 'hello' }] })
  })

  it('asks before a document in a release is published alone, and names the rest', async () => {
    const t = setup()
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['home', 'hello', 'grace'],
    })
    const error = await t.fail('documents.publish', { documents: [{ id: 'grace' }] })
    expect(error.code).toBe('conflict')
    expect(error.message).toContain('is in the release "Launch"')
    expect(error.details).toMatchObject({
      reason: 'in_release',
      release: release.id,
      publishWith: ['home', 'hello'],
    })
    expect(await t.published('grace')).toBeNull()
    // Scheduling it alone is refused the same way.
    expect((await t.fail('schedule.publish', { documents: ['grace'], at: t.at(60) })).details).toMatchObject({
      reason: 'in_release',
    })

    // Published with the rest, by any route, the release is published.
    await t.call('documents.publish', { documents: ['grace', 'home', 'hello'].map((id) => ({ id })) })
    expect((await t.call('releases.get', { id: release.id })).release.state).toBe('published')
  })

  it('publishes nothing when one document is not ready, and says what is wrong', async () => {
    const t = setup()
    await t.launch()
    await t.call('documents.create', { type: 'post', id: 'broken', document: { title: 'No author' } })
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['home', 'hello', 'broken'],
    })
    const check = await t.call('releases.check', { id: release.id })
    expect(check.ready).toBe(false)
    // grace is referenced by hello but not in the release: hello cannot go without her.
    expect(check.publishWith).toEqual(['grace'])
    expect(check.problems.map((problem: { id: string }) => problem.id).sort()).toContain('broken')

    const error = await t.fail('releases.publish', { id: release.id })
    expect(error.code).toBe('validation')
    for (const id of ['home', 'hello', 'broken']) expect(await t.published(id)).toBeNull()
    const got = await t.call('releases.get', { id: release.id })
    expect(got.release).toMatchObject({ state: 'open', errorCode: 'validation' })
    expect(got.release.lastError).toContain('cannot be published')
  })

  it('says which documents went on a store without transactions', async () => {
    const t = setup({
      transactions: false,
      // Someone else publishes "home" while the release is being written, after "grace" went.
      store: (inner) =>
        new Proxy(inner, {
          get(target, key, receiver) {
            if (key !== 'write') return Reflect.get(target, key, receiver)
            return async (
              mutations: Parameters<DocumentStore['write']>[0],
              options: Parameters<DocumentStore['write']>[1],
            ) => {
              const racing = mutations.some(
                (m) => m.op === 'create' && m.perspective === 'published' && m.doc._id === 'home',
              )
              if (racing) {
                const [draft] = await target.get(['home'], { perspective: 'draft' })
                await target.write([{ op: 'create', doc: draft!, perspective: 'published' }], options)
              }
              return target.write(mutations, options)
            }
          },
        }),
    })
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['grace', 'hello', 'home'],
    })
    const error = await t.fail('releases.publish', { id: release.id })
    expect(error.message).toContain('no transactions')
    expect(error.details?.applied).toEqual(['grace', 'hello'])
    const got = await t.call('releases.get', { id: release.id })
    expect(got.release).toMatchObject({ state: 'open', applied: ['grace', 'hello'] })
  })

  it('is published only by whoever may publish every document in it', async () => {
    const noPeople: AccessPolicy = {
      name: 'no-people',
      write: (actor, operation, doc) =>
        !(actor.id === ben.id && operation === 'documents.publish' && doc.type === 'person'),
    }
    const t = setup({ access: [noPeople] })
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['home', 'hello', 'grace'],
    })
    const error = await t.fail('releases.publish', { id: release.id }, ben)
    expect(error.code).toBe('forbidden')
    expect(error.message).toContain('"grace"')
    expect((await t.call('releases.get', { id: release.id }, ben)).may.publish).toBe(false)
    expect(await t.published('home')).toBeNull()
  })

  it('takes a deleted document out of its release', async () => {
    const t = setup()
    await t.launch()
    await t.call('documents.create', { type: 'person', id: 'temp', document: { name: 'Temp' } })
    const { release } = await t.call('releases.create', { title: 'Launch', documents: ['temp', 'grace'] })
    await t.call('documents.discardDraft', { id: 'temp' })
    expect((await t.call('releases.get', { id: release.id })).release.documents).toEqual(['grace'])
  })
})

describe('preview', () => {
  it('gives one link that shows every draft in the release and nothing else', async () => {
    const t = setup()
    await t.launch()
    await t.call('documents.create', { type: 'person', id: 'other', document: { name: 'Not in it' } })
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['grace', 'hello', 'home'],
    })
    const link = await t.call('releases.preview', { id: release.id })
    // A person has no page, so the link opens the first document that has one.
    expect(link.document).toBe('hello')
    expect(link.url).toMatch(/^https:\/\/site\.example\/blog\/hello\?vandra-preview=vpt_/)
    const viewer = await t.host.core.previewActor(link.token)
    const read = (name: string, input: unknown) =>
      t.host.core.call(name, input, { actor: viewer }) as Promise<any>
    const home = await read('documents.query', {
      from: 'page',
      perspective: 'draft',
      select: { title: true, featured: { title: true, author: { name: true } } },
    })
    expect(home.items).toMatchObject([
      { title: 'Home', _status: 'draft', featured: { title: 'Hello', author: { name: 'Grace' } } },
    ])
    expect((await read('documents.get', { id: 'other', perspective: 'draft' })).document).toBeNull()

    const named = await t.call('releases.preview', { id: release.id, document: 'home' })
    expect(named.url).toMatch(/^https:\/\/site\.example\/home\?/)
    expect((await t.fail('releases.preview', { id: release.id, document: 'other' })).code).toBe('validation')
  })
})

describe('scheduling a release', () => {
  it('publishes it when the time comes, with the documents it holds then', async () => {
    const t = setup()
    await t.launch()
    await t.call('documents.create', { type: 'person', id: 'late', document: { name: 'Late' } })
    const { release } = await t.call('releases.create', { title: 'Launch', documents: ['grace', 'hello'] })
    const scheduled = (await t.call('releases.schedule', { id: release.id, at: t.at(60) })).release
    expect(scheduled).toMatchObject({ state: 'scheduled', publishAt: t.at(60) })
    await t.call('releases.add', { id: release.id, documents: ['home', 'late'] })
    await t.call('releases.remove', { id: release.id, documents: ['late'] })
    const { schedules } = await t.call('schedule.list', { status: 'scheduled' })
    expect(schedules).toHaveLength(1)
    expect(schedules[0].documents).toEqual(['grace', 'hello', 'home'])
    expect((await t.call('releases.get', { id: release.id })).schedule).toEqual({ status: 'scheduled' })

    t.advance(60)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ done: 1 })
    expect(await t.published('home')).toMatchObject({ title: 'Home' })
    expect(await t.published('late')).toBeNull()
    expect((await t.call('releases.get', { id: release.id })).release).toMatchObject({
      state: 'published',
      publishedBy: { id: 'github:1' },
    })
  })

  it('cannot be scheduled while it could not be published', async () => {
    const t = setup()
    await t.launch()
    const { release } = await t.call('releases.create', { title: 'Launch', documents: ['home'] })
    const error = await t.fail('releases.schedule', { id: release.id, at: t.at(60) })
    expect(error.code).toBe('validation')
    expect(error.details?.publishWith).toEqual(['hello'])
    expect((await t.call('schedule.list', {})).schedules).toEqual([])
  })

  it('cancels its schedule when published by hand, archived or unscheduled', async () => {
    const t = setup()
    await t.launch()
    const one = (await t.call('releases.create', { title: 'One', documents: ['grace', 'hello', 'home'] }))
      .release
    await t.call('releases.schedule', { id: one.id, at: t.at(60) })
    await t.call('releases.publish', { id: one.id })
    expect((await t.call('schedule.list', { status: 'scheduled' })).schedules).toEqual([])

    await t.call('documents.create', { type: 'person', id: 'x', document: { name: 'X' } })
    const two = (await t.call('releases.create', { title: 'Two', documents: ['x'] })).release
    await t.call('releases.schedule', { id: two.id, at: t.at(30) })
    const unscheduled = (await t.call('releases.unschedule', { id: two.id })).release
    expect(unscheduled.state).toBe('open')
    expect(unscheduled).not.toHaveProperty('publishAt')
    await t.call('releases.schedule', { id: two.id, at: t.at(30) })
    await t.call('releases.archive', { id: two.id })
    expect((await t.call('schedule.list', { status: 'scheduled' })).schedules).toEqual([])
  })

  it('follows its schedule when that is cancelled or moved on its own', async () => {
    const t = setup()
    await t.launch()
    const { release } = await t.call('releases.create', {
      title: 'Launch',
      documents: ['grace', 'hello', 'home'],
    })
    await t.call('releases.schedule', { id: release.id, at: t.at(60) })
    const [entry] = (await t.call('schedule.list', { status: 'scheduled' })).schedules
    await t.call('schedule.publish', { id: entry.id, documents: entry.documents, at: t.at(30) })
    expect((await t.call('releases.get', { id: release.id })).release).toMatchObject({
      state: 'scheduled',
      publishAt: t.at(30),
    })

    await t.call('schedule.cancel', { id: entry.id })
    const after = (await t.call('releases.get', { id: release.id })).release
    expect(after.state).toBe('open')
    expect(after).not.toHaveProperty('publishAt')
    expect((await t.call('releases.list', { state: 'scheduled' })).releases).toEqual([])
    // It can still be changed, and scheduled again.
    await t.call('releases.remove', { id: release.id, documents: ['home'] })
    await t.call('releases.schedule', { id: release.id, at: t.at(10) })
    t.advance(11)
    await t.call('schedule.run', {}, cron)
    expect((await t.call('releases.get', { id: release.id })).release.state).toBe('published')
  })

  it('is changed only by whoever may publish it while it is scheduled', async () => {
    const noPublish: AccessPolicy = {
      name: 'ben-writes',
      permits: (actor, permission) => actor.id !== ben.id || permission !== 'documents.publish',
    }
    const t = setup({ access: [noPublish] })
    await t.launch()
    const { release } = await t.call('releases.create', { title: 'Launch', documents: ['grace', 'hello'] })
    await t.call('releases.schedule', { id: release.id, at: t.at(60) })
    expect((await t.fail('releases.remove', { id: release.id, documents: ['hello'] }, ben)).code).toBe(
      'forbidden',
    )
    expect((await t.call('releases.get', { id: release.id })).release.documents).toEqual(['grace', 'hello'])
  })

  it('refuses a document with a publish schedule of its own', async () => {
    const t = setup()
    await t.call('documents.create', { type: 'person', id: 'x', document: { name: 'X' } })
    await t.call('schedule.publish', { documents: ['x'], at: t.at(60) })
    const error = await t.fail('releases.create', { title: 'One', documents: ['x'] })
    expect(error.code).toBe('conflict')
    expect(error.message).toContain('publish schedule of its own')
  })

  it('publishes on demand only without @vandracms/schedule', async () => {
    const t = setup({ scheduling: false })
    await t.launch()
    const { release } = await t.call('releases.create', { title: 'Launch', documents: ['grace'] })
    expect((await t.fail('releases.schedule', { id: release.id, at: t.at(60) })).code).toBe('unsupported')
    expect((await t.call('releases.get', { id: release.id })).may.schedule).toBe(false)
  })
})
