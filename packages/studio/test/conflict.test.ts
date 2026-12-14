import { createCore, defineSchema, defineType, f, LOCAL_ACTOR, type StoredDocument } from '@vandra/core'
import { memoryStore } from '@vandra/store-memory'
import { describe, expect, it } from 'vitest'
import { createDemo } from '../app/demo.js'
import { timeline } from '../src/history.js'
import { ActorNames, createApi, createCoreAdapter, DocumentSession } from '../src/index.js'
import { setStep } from '../src/model.js'

const doc = (session: DocumentSession) => session.getState().doc as StoredDocument
const other = { id: 'github:2', kind: 'person' as const, claims: {} }

async function setup() {
  const { core } = await createDemo()
  const api = createApi(createCoreAdapter(core))
  const open = async (id: string) => {
    const session = new DocumentSession({ api, id, drafts: true, debounceMs: 5 })
    await session.load()
    return session
  }
  const call = core.call as (name: string, input: unknown, options: unknown) => Promise<unknown>
  const theirs = (id: string, patch: unknown[]) => call('documents.patch', { id, patch }, { actor: other })
  const stored = async (id: string) =>
    (await api['documents.get']({ id, perspective: 'draft' })).document as StoredDocument
  return { core, api, open, theirs, stored }
}

describe('a conflict', () => {
  it('shows their version and mine for each field that collides', async () => {
    const { open, theirs } = await setup()
    const session = await open('grace')
    await theirs('grace', [{ set: { path: ['role'], value: 'Admiral' } }])
    session.change(setStep(doc(session), ['role'], 'Programmer'))
    await session.flush()
    const conflict = session.conflict
    expect(conflict?.paths).toEqual([['role']])
    expect(conflict?.theirs.role).toBe('Admiral')
    expect(conflict?.theirs._updatedBy).toBe('github:2')
    expect(conflict?.mine.role).toBe('Programmer')
  })

  it('keeps theirs on one field and mine on another, and my other changes, then saves', async () => {
    const { open, theirs, stored } = await setup()
    const session = await open('grace')
    await theirs('grace', [
      { set: { path: ['role'], value: 'Admiral' } },
      { set: { path: ['name'], value: 'Grace B. Hopper' } },
    ])
    session.change(setStep(doc(session), ['role'], 'Programmer'))
    session.change(setStep(doc(session), ['name'], 'Amazing Grace'))
    await session.flush()
    expect(session.conflict?.paths).toEqual([['role'], ['name']])

    await session.resolveConflict((path) => (path[0] === 'role' ? 'theirs' : 'mine'))
    expect(session.conflict).toBeUndefined()
    expect(session.getState().save).toBe('saved')
    const saved = await stored('grace')
    expect([saved.role, saved.name]).toEqual(['Admiral', 'Amazing Grace'])
    expect([doc(session).role, doc(session).name]).toEqual(['Admiral', 'Amazing Grace'])
  })

  it('keeping all of theirs drops only the colliding changes', async () => {
    const { open, theirs, stored } = await setup()
    const session = await open('ada')
    session.change(setStep(doc(session), ['role'], 'Chief'))
    // Not saved yet: their change lands first.
    await theirs('ada', [{ set: { path: ['role'], value: 'Editor in chief' } }])
    await session.flush()
    expect(session.conflict?.paths).toEqual([['role']])
    session.change(setStep(doc(session), ['name'], 'Ada, Countess of Lovelace'))
    await session.resolveConflict(() => 'theirs')
    const saved = await stored('ada')
    expect([saved.role, saved.name]).toEqual(['Editor in chief', 'Ada, Countess of Lovelace'])
  })
})

describe('history and restore', () => {
  it('lists writes newest first with their actors, and restores an old version as a draft', async () => {
    const { api, core, stored } = await setup()
    const history = {
      entries: timeline((await api['documents.history']({ id: 'ada', content: true })).entries),
    }
    expect(history.entries.map((entry) => [entry.operation, entry.actor])).toEqual([
      ['documents.publish', 'github:1936'],
      ['documents.patch', 'github:1936'],
      ['documents.patch', 'local:mcp'],
      ['documents.publish', 'local'],
      ['documents.create', 'local'],
    ])
    const agent = history.entries[2]!
    expect(agent.document?.role).toBe('Editor at large')
    await api['documents.restore']({ id: 'ada', rev: agent.rev })
    expect((await stored('ada')).role).toBe('Editor at large')
    const live = await core.call(
      'documents.get',
      { id: 'ada', perspective: 'published' },
      { actor: LOCAL_ACTOR },
    )
    expect((live as { document: StoredDocument }).document.role).toBe('Editor')
    const after = await api['documents.history']({ id: 'ada' })
    expect(after.entries[0]?.operation).toBe('documents.restore')
  })
})

describe('actor names', () => {
  it('come from actors.resolve, asked once per id', async () => {
    const { core } = await setup()
    const calls: unknown[] = []
    const adapter = createCoreAdapter(core)
    const names = new ActorNames({
      call: (name, input) => {
        calls.push([name, input])
        return adapter.call(name, input)
      },
    })
    const profiles = await names.resolve(['github:1936', 'local', 'unknown:1'])
    expect(profiles.get('github:1936')?.name).toBe('Margaret Hamilton')
    expect(profiles.has('unknown:1')).toBe(false)
    await names.resolve(['github:1936', 'unknown:1'])
    expect(calls).toHaveLength(1)
  })

  it('are left as ids when the server has no actors.resolve, which is then not asked again', async () => {
    const schema = defineSchema({ types: [defineType({ name: 'note', fields: { title: f.string() } })] })
    const core = createCore({ schema, store: memoryStore() })
    const adapter = createCoreAdapter(core)
    let calls = 0
    const names = new ActorNames({
      call: (name, input) => {
        calls++
        return adapter.call(name, input)
      },
    })
    expect((await names.resolve(['github:1'])).size).toBe(0)
    await names.resolve(['github:2'])
    expect(calls).toBe(1)
  })
})
