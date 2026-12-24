import {
  type AccessPolicy,
  type Actor,
  createHost,
  defineOperation,
  definePlugin,
  defineSchema,
  defineType,
  f,
  s,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it, vi } from 'vitest'
import { ENTRY_TYPE, type ScheduleOptions, schedule } from '../src/index.js'
import { scheduleSchema } from '../src/schema.js'

const post = defineType({
  name: 'post',
  fields: { title: f.string().required(), author: f.reference('person') },
})
const person = defineType({ name: 'person', fields: { name: f.string().required() } })
const schema = defineSchema({ types: [post, person], plugins: [scheduleSchema()] })
const ada: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }
const cron: Actor = { id: 'token:cron', kind: 'agent', claims: { scope: 'write' } }
const START = Date.parse('2026-12-15T10:00:00.000Z')

function setup(options: ScheduleOptions & { access?: AccessPolicy[]; drafts?: boolean } = {}) {
  let now = START
  const { access, drafts = true, ...rest } = options
  const store = memoryStore({ capabilities: { drafts } })
  const plugins = [
    schedule({ timer: false, now: () => now, ...rest }),
    ...(access ?? []).map((policy, index) => definePlugin({ name: `test-access-${index}`, access: policy })),
  ]
  const host = createHost({ schema, store, plugins }, { mode: 'local', now: () => now })
  const call = <T = any>(name: string, input: unknown, actor: Actor = ada) =>
    host.core.call(name, input, { actor }) as Promise<T>
  const advance = (minutes: number) => {
    now += minutes * 60_000
  }
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
  const draft = async (id: string, title = 'Hello') => {
    await call('documents.create', { type: 'post', id, document: { title } })
  }
  const published = async (id: string) =>
    (await call<{ document: unknown }>('documents.get', { id, perspective: 'published' })).document
  return { host, store, call, advance, at, draft, published }
}

describe('schedule.publish', () => {
  it('publishes the draft when the time comes', async () => {
    const t = setup()
    await t.draft('hello')
    const out = await t.call('schedule.publish', { documents: ['hello'], at: t.at(60) })
    expect(out.ready).toBe(true)
    expect(out.schedule).toMatchObject({
      action: 'publish',
      documents: ['hello'],
      status: 'scheduled',
      by: { id: 'github:1', name: 'Ada' },
    })

    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ attempted: 0, next: t.at(60) })
    expect(await t.published('hello')).toBeNull()

    t.advance(60)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ attempted: 1, done: 1 })
    expect(await t.published('hello')).toMatchObject({ title: 'Hello', _updatedBy: 'github:1' })

    const { schedules } = await t.call('schedule.list', {})
    expect(schedules).toHaveLength(1)
    expect(schedules[0]).toMatchObject({ status: 'done', attempts: 1 })
    expect(schedules[0].by).toEqual({ id: 'github:1', name: 'Ada' })
    expect(schedules[0]).not.toHaveProperty('actor')
  })

  it('publishes the draft as it is then, not as it was when scheduled', async () => {
    const t = setup()
    await t.draft('hello', 'First')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    await t.call('documents.patch', { id: 'hello', patch: [{ set: { path: ['title'], value: 'Second' } }] })
    t.advance(5)
    await t.call('schedule.run', {}, cron)
    expect(await t.published('hello')).toMatchObject({ title: 'Second' })
  })

  it('publishes several documents together', async () => {
    const t = setup()
    await t.call('documents.create', { type: 'person', id: 'ada', document: { name: 'Ada' } })
    await t.call('documents.create', {
      type: 'post',
      id: 'p1',
      document: { title: 'One', author: { _ref: 'ada' } },
    })
    const alone = await t.call('schedule.publish', { documents: ['p1'], at: t.at(5) })
    expect(alone.ready).toBe(false)
    expect(alone.publishWith).toEqual(['ada'])
    await t.call('schedule.cancel', { id: alone.schedule.id })

    const both = await t.call('schedule.publish', { documents: ['p1', 'ada'], at: t.at(5) })
    expect(both.ready).toBe(true)
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ done: 1 })
    expect(await t.published('p1')).not.toBeNull()
    expect(await t.published('ada')).not.toBeNull()
  })

  it('refuses a time in the past or one that is not a time', async () => {
    const t = setup()
    await t.draft('hello')
    await expect(t.call('schedule.publish', { documents: ['hello'], at: t.at(-1) })).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(t.call('schedule.publish', { documents: ['hello'], at: 'tomorrow' })).rejects.toMatchObject({
      code: 'validation',
    })
  })

  it('refuses a second waiting schedule of the same kind for a document, and moves one by id', async () => {
    const t = setup()
    await t.draft('hello')
    const first = await t.call('schedule.publish', { documents: ['hello'], at: t.at(60) })
    await expect(t.call('schedule.publish', { documents: ['hello'], at: t.at(30) })).rejects.toMatchObject({
      code: 'conflict',
      details: { schedule: first.schedule.id },
    })
    const moved = await t.call('schedule.publish', {
      documents: ['hello'],
      at: t.at(30),
      id: first.schedule.id,
    })
    expect(moved.schedule).toMatchObject({ id: first.schedule.id, at: t.at(30) })
    // A publish and an unpublish can wait side by side: live for a week.
    await t.call('schedule.unpublish', { documents: ['hello'], at: t.at(7 * 24 * 60) })
    expect(
      (await t.call('schedule.list', { documentId: 'hello' })).schedules.map((s: any) => s.action),
    ).toEqual(['publish', 'unpublish'])
  })

  it('refuses a document the caller may not publish', async () => {
    const author: Actor = { id: 'github:2', kind: 'person', claims: {} }
    const t = setup({
      access: [
        {
          name: 'no-publish-for-authors',
          permits: (actor, permission) => actor.id !== 'github:2' || permission !== 'documents.publish',
        },
      ],
    })
    await t.draft('hello')
    await expect(
      t.call('schedule.publish', { documents: ['hello'], at: t.at(5) }, author),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses on a store without drafts', async () => {
    const t = setup({ drafts: false })
    await t.call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hi' } })
    await expect(t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })).rejects.toMatchObject({
      code: 'unsupported',
    })
  })
})

describe('schedule.run', () => {
  it('runs as the person who scheduled it, with the rules of the day it runs', async () => {
    let allowed = true
    const t = setup({
      access: [
        {
          name: 'switch',
          permits: (actor, permission) =>
            permission !== 'documents.publish' || allowed || actor.kind !== 'person',
        },
      ],
    })
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    allowed = false
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ failed: 1 })
    expect(await t.published('hello')).toBeNull()
    const [entry] = (await t.call('schedule.list', {})).schedules
    expect(entry).toMatchObject({ status: 'failed', errorCode: 'forbidden' })
  })

  it('fails at once on a validation problem, and keeps the error', async () => {
    const t = setup()
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    await t.call('documents.patch', { id: 'hello', patch: [{ unset: { path: ['title'] } }] })
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ failed: 1, retrying: 0 })
    const [entry] = (await t.call('schedule.list', {})).schedules
    expect(entry).toMatchObject({ status: 'failed', errorCode: 'validation' })
    expect(entry.lastError).toMatch(/cannot be published/)
  })

  it('retries an error that may pass', async () => {
    const errors: unknown[] = []
    const t = setup({ retryDelays: [1], onError: (error) => errors.push(error) })
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    const write = t.store.write.bind(t.store)
    let down = true
    t.store.write = (async (mutations, options) => {
      if (down && options?.operation === 'documents.publish') throw new Error('The store did not answer.')
      return write(mutations, options)
    }) as typeof t.store.write
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ retrying: 1 })
    expect(errors).toHaveLength(1)
    // Not again before the retry is due.
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ attempted: 0 })
    down = false
    t.advance(1)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ done: 1 })
    expect(await t.published('hello')).not.toBeNull()
  })

  it('unpublishes, and counts a document already down as done', async () => {
    const t = setup()
    await t.draft('a')
    await t.draft('b')
    await t.call('documents.publish', { documents: [{ id: 'a' }, { id: 'b' }] })
    await t.call('schedule.unpublish', { documents: ['a', 'b'], at: t.at(5) })
    await t.call('documents.unpublish', { id: 'b' })
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ done: 1 })
    expect(await t.published('a')).toBeNull()
  })

  it('carries a schedule out once when two runs meet', async () => {
    const t = setup()
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    t.advance(5)
    const [one, two] = await Promise.all([t.call('schedule.run', {}, cron), t.call('schedule.run', {}, cron)])
    expect(one.attempted + two.attempted).toBe(1)
  })

  it('prunes done schedules after keepDays', async () => {
    const t = setup({ keepDays: 1 })
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    t.advance(5)
    await t.call('schedule.run', {}, cron)
    t.advance(24 * 60 + 1)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ pruned: 1 })
    expect((await t.call('schedule.list', {})).schedules).toEqual([])
  })

  it('needs its own permission', async () => {
    const t = setup({
      access: [
        {
          name: 'no-run',
          permits: (actor, permission) => permission !== 'schedule.run' || actor.kind === 'agent',
        },
      ],
    })
    await expect(t.call('schedule.run', {})).rejects.toMatchObject({ code: 'forbidden' })
    await expect(t.call('schedule.run', {}, cron)).resolves.toMatchObject({ attempted: 0 })
  })

  it('runs on its own timer', async () => {
    let now = Date.now()
    const store = memoryStore({ capabilities: { drafts: true } })
    const host = createHost(
      { schema, store, plugins: [schedule({ now: () => now })] },
      { mode: 'local', now: () => now },
    )
    const call = (name: string, input: unknown) => host.core.call(name, input, { actor: ada })
    await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hi' } })
    await call('schedule.publish', { documents: ['hello'], at: new Date(now + 50).toISOString() })
    now += 50
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect((await call('documents.get', { id: 'hello', perspective: 'published' })) as any).toMatchObject({
      document: { title: 'Hi' },
    })
  })
})

describe('the timer when the store fails', () => {
  it('survives a failed read and publishes once the store is back', async () => {
    vi.useFakeTimers({ now: START })
    try {
      const store = memoryStore({ capabilities: { drafts: true } })
      let down = false
      const flaky: typeof store = {
        ...store,
        async *list(type, opts) {
          if (down) throw new Error('connection lost')
          yield* store.list(type, opts)
        },
      }
      const host = createHost({ schema, store: flaky, plugins: [schedule()] }, { mode: 'local' })
      const call = (name: string, input: unknown) => host.core.call(name, input, { actor: ada })
      await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hi' } })
      await call('schedule.publish', { documents: ['hello'], at: new Date(START + 60_000).toISOString() })
      const published = async () => (await store.get(['hello'], { perspective: 'published' }))[0]
      down = true
      // An unhandled rejection here fails the test run.
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      expect(await published()).toBeNull()
      down = false
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(await published()).toMatchObject({ title: 'Hi' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks again when the store is down as the server starts', async () => {
    vi.useFakeTimers({ now: START })
    try {
      const store = memoryStore({ capabilities: { drafts: true } })
      const first = createHost({ schema, store, plugins: [schedule({ timer: false })] }, { mode: 'local' })
      const call = (name: string, input: unknown) => first.core.call(name, input, { actor: ada })
      await call('documents.create', { type: 'post', id: 'hello', document: { title: 'Hi' } })
      await call('schedule.publish', { documents: ['hello'], at: new Date(START + 60_000).toISOString() })
      let failures = 1
      const flaky: typeof store = {
        ...store,
        async *list(type, opts) {
          if (failures-- > 0) throw new Error('connection lost')
          yield* store.list(type, opts)
        },
      }
      createHost({ schema, store: flaky, plugins: [schedule()] }, { mode: 'local' })
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      expect((await store.get(['hello'], { perspective: 'published' }))[0]).toMatchObject({ title: 'Hi' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('schedule.list and schedule.cancel', () => {
  it('hides schedules of documents the caller cannot read, and the entries themselves', async () => {
    const reader: Actor = { id: 'github:3', kind: 'person', claims: {} }
    const t = setup({
      access: [{ name: 'hide', read: (actor, type) => actor.id !== 'github:3' || type !== 'post' }],
    })
    await t.draft('hello')
    await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    expect((await t.call('schedule.list', {}, reader)).schedules).toEqual([])
    expect((await t.call('schedule.list', {})).schedules).toHaveLength(1)
    const [id] = (await t.call('schedule.list', {})).schedules.map((entry: { id: string }) => entry.id)
    expect(await t.call('documents.get', { id })).toEqual({ document: null })
    const query = await t.call('documents.query', { query: { from: ENTRY_TYPE } }).catch((error) => error)
    expect(JSON.stringify(query)).not.toContain(id)
  })

  it('cancels, and needs the action’s permission to', async () => {
    const author: Actor = { id: 'github:2', kind: 'person', claims: {} }
    const t = setup({
      access: [
        {
          name: 'no-publish-for-authors',
          permits: (actor, permission) => actor.id !== 'github:2' || permission !== 'documents.publish',
        },
      ],
    })
    await t.draft('hello')
    const { schedule: entry } = await t.call('schedule.publish', { documents: ['hello'], at: t.at(5) })
    await expect(t.call('schedule.cancel', { id: entry.id }, author)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await t.call('schedule.cancel', { id: entry.id })).toEqual({ id: entry.id, cancelled: true })
    t.advance(5)
    expect(await t.call('schedule.run', {}, cron)).toMatchObject({ attempted: 0 })
    expect(await t.published('hello')).toBeNull()
    expect(await t.call('schedule.cancel', { id: entry.id })).toEqual({ id: entry.id, cancelled: false })
  })

  it('needs its schema half', () => {
    expect(() =>
      createHost(
        {
          schema: defineSchema({ types: [post, person] }),
          store: memoryStore(),
          plugins: [schedule({ timer: false })],
        },
        { mode: 'local' },
      ),
    ).toThrow(/scheduleSchema/)
  })
})

describe('a revoked API token', () => {
  it("takes its waiting schedules with it, and leaves everyone else's", async () => {
    let now = START
    const revoke = defineOperation({
      name: 'authToken.revoke',
      description: 'Stands in for the token plugin.',
      input: s.object({ id: s.string() }),
      output: s.object({}),
      permission: 'authToken.manage',
      mutates: true,
      run: async () => ({}),
    })
    const host = createHost(
      {
        schema,
        store: memoryStore({ capabilities: { drafts: true } }),
        plugins: [
          schedule({ timer: false, now: () => now }),
          definePlugin({ name: 'auth-token', prefix: 'authToken', operations: [revoke] }),
        ],
      },
      { mode: 'local', now: () => now },
    )
    const call = <T = any>(name: string, input: unknown, actor: Actor) =>
      host.core.call(name, input, { actor }) as Promise<T>
    const agent: Actor = { id: 'token:abc', kind: 'agent', claims: { scope: 'write' } }
    const at = new Date(now + 60 * 60_000).toISOString()
    for (const id of ['one', 'two'])
      await call('documents.create', { type: 'post', id, document: { title: id } }, ada)
    await call('schedule.publish', { documents: ['one'], at }, agent)
    await call('schedule.publish', { documents: ['two'], at }, ada)

    await call('authToken.revoke', { id: 'other' }, ada)
    expect((await call('schedule.list', {}, ada)).schedules).toHaveLength(2)
    await call('authToken.revoke', { id: 'abc' }, ada)
    const left = (await call('schedule.list', {}, ada)).schedules
    expect(left.map((one: { documents: string[] }) => one.documents)).toEqual([['two']])

    now += 60 * 60_000
    await call('schedule.run', {}, cron)
    const get = (id: string) => call('documents.get', { id, perspective: 'published' }, ada)
    expect((await get('one')).document).toBeNull()
    expect((await get('two')).document).not.toBeNull()
  })
})
