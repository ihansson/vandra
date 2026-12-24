import { type StoredDocument, VandraError } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { memoryStore } from '../src/index.js'

const doc = (id: string, extra: Record<string, unknown> = {}): StoredDocument => ({
  _id: id,
  _type: 'post',
  _rev: '',
  _createdAt: '2026-12-01T09:30:00.000Z',
  _updatedAt: '2026-12-01T09:30:00.000Z',
  _updatedBy: 'test:1',
  ...extra,
})

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iterable) out.push(item)
  return out
}

describe('memoryStore', () => {
  it('declares its capabilities and the interface version', () => {
    const store = memoryStore()
    expect(store.apiVersion).toBe(1)
    expect(store.capabilities).toMatchObject({ drafts: true, transactions: true, query: false })
    expect(store.query).toBeUndefined()
  })

  it('assigns a revision on create and returns documents in the order asked', async () => {
    const store = memoryStore()
    const result = await store.write([
      { op: 'create', doc: doc('a', { _rev: 'ignored' }), perspective: 'published' },
      { op: 'create', doc: doc('b'), perspective: 'published' },
    ])
    expect(result.ok).toBe(true)
    const [b, missing, a] = await store.get(['b', 'nope', 'a'])
    expect(missing).toBeNull()
    expect(a?._rev).toMatch(/^[0-9a-f]{16}$/)
    expect(a?._rev).not.toBe('ignored')
    expect(b?._rev).toBe(result.results[1]?.ok ? result.results[1].rev : undefined)
  })

  it('keeps draft and published copies apart', async () => {
    const store = memoryStore()
    await store.write([
      { op: 'create', doc: doc('a', { title: 'Live' }), perspective: 'published' },
      { op: 'create', doc: doc('a', { title: 'Working copy' }), perspective: 'draft' },
      { op: 'create', doc: doc('b', { _type: 'page' }), perspective: 'draft' },
    ])
    expect((await store.get(['a']))[0]?.title).toBe('Live')
    expect((await store.get(['a'], { perspective: 'draft' }))[0]?.title).toBe('Working copy')
    expect((await store.get(['b']))[0]).toBeNull()
    expect((await collect(store.list(null, { perspective: 'draft' }))).map((d) => d._id)).toEqual(['a', 'b'])
    expect((await collect(store.list('page', { perspective: 'draft' }))).map((d) => d._id)).toEqual(['b'])
    expect(await collect(store.list('page'))).toEqual([])
  })

  it('rejects a replace or delete whose ifRev does not match', async () => {
    const store = memoryStore()
    const created = await store.write([
      { op: 'create', doc: doc('a', { title: 'One' }), perspective: 'published' },
    ])
    const rev = created.results[0]?.ok ? created.results[0].rev : undefined
    const stale = await store.write([
      { op: 'replace', doc: doc('a', { title: 'Two' }), perspective: 'published', ifRev: 'stale' },
    ])
    expect(stale.ok).toBe(false)
    expect(stale.results[0]).toMatchObject({ ok: false, code: 'conflict', currentRev: rev })
    const fresh = await store.write([
      { op: 'replace', doc: doc('a', { title: 'Two' }), perspective: 'published', ifRev: rev! },
    ])
    expect(fresh.ok).toBe(true)
    expect((await store.get(['a']))[0]?.title).toBe('Two')
    expect((await store.write([{ op: 'delete', id: 'a', perspective: 'published', ifRev: rev! }])).ok).toBe(
      false,
    )
  })

  it('reports create over an existing copy and writes to missing ones', async () => {
    const store = memoryStore({ documents: [doc('a')] })
    const again = await store.write([{ op: 'create', doc: doc('a'), perspective: 'published' }])
    expect(again.results[0]).toMatchObject({ ok: false, code: 'already_exists' })
    const missing = await store.write([{ op: 'delete', id: 'zzz', perspective: 'published' }])
    expect(missing.results[0]).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('applies nothing when a transaction fails', async () => {
    const store = memoryStore({ documents: [doc('a')] })
    const result = await store.write([
      { op: 'create', doc: doc('b'), perspective: 'published' },
      { op: 'create', doc: doc('a'), perspective: 'published' },
      { op: 'create', doc: doc('c'), perspective: 'published' },
    ])
    expect(result.ok).toBe(false)
    expect(result.results).toHaveLength(2)
    expect(store.snapshot().published.map((d) => d._id)).toEqual(['a'])
  })

  it('applies mutations up to the failure when transactions are off', async () => {
    const store = memoryStore({ documents: [doc('a')], capabilities: { transactions: false } })
    const result = await store.write([
      { op: 'create', doc: doc('b'), perspective: 'published' },
      { op: 'create', doc: doc('a'), perspective: 'published' },
      { op: 'create', doc: doc('c'), perspective: 'published' },
    ])
    expect(result.ok).toBe(false)
    expect(store.snapshot().published.map((d) => d._id)).toEqual(['a', 'b'])
  })

  it('refuses the draft perspective when drafts are off', async () => {
    const store = memoryStore({ capabilities: { drafts: false } })
    await expect(store.get(['a'], { perspective: 'draft' })).rejects.toBeInstanceOf(VandraError)
    await expect(store.write([{ op: 'create', doc: doc('a'), perspective: 'draft' }])).rejects.toMatchObject({
      code: 'unsupported',
    })
  })

  it('never hands out references to its own state', async () => {
    const input = doc('a', { tags: ['x'] })
    const store = memoryStore()
    await store.write([{ op: 'create', doc: input, perspective: 'published' }])
    ;(input.tags as string[]).push('changed after write')
    const [first] = await store.get(['a'])
    ;(first!.tags as string[]).push('changed after read')
    expect((await store.get(['a']))[0]?.tags).toEqual(['x'])
  })

  it('records history newest first, notifies watchers and moves the version', async () => {
    const store = memoryStore()
    const seen: string[][] = []
    const stop = store.watch!((ids) => seen.push(ids))
    const before = await store.version!()
    await store.write([{ op: 'create', doc: doc('a', { title: 'One' }), perspective: 'published' }], {
      actor: 'github:1',
      operation: 'documents.create',
    })
    await store.write([{ op: 'replace', doc: doc('a', { title: 'Two' }), perspective: 'published' }], {
      operation: 'documents.patch',
      patches: { a: [{ set: { path: ['title'], value: 'Two', expect: 'One' } }] },
    })
    stop()
    await store.write([{ op: 'delete', id: 'a', perspective: 'published' }])

    expect(seen).toEqual([['a'], ['a']])
    expect(await store.version!()).not.toBe(before)
    const entries = await collect(store.history!('a'))
    expect(entries.map((entry) => entry.operation)).toEqual([
      'store.delete',
      'documents.patch',
      'documents.create',
    ])
    expect(entries[2]).toMatchObject({ actor: 'github:1', doc: { title: 'One' } })
    expect(entries[1]?.patch).toHaveLength(1)
  })

  it('leaves out the methods of capabilities that are off', () => {
    const store = memoryStore({ capabilities: { history: false, watch: false, version: false } })
    expect(store.history).toBeUndefined()
    expect(store.watch).toBeUndefined()
    expect(store.version).toBeUndefined()
  })

  it('refuses a draft mutation without drafts before applying any of the write', async () => {
    const store = memoryStore({ capabilities: { drafts: false, transactions: false } })
    const seen: string[][] = []
    store.watch!((changed) => seen.push(changed))
    await expect(
      store.write([
        { op: 'create', doc: doc('a'), perspective: 'published' },
        { op: 'create', doc: doc('b'), perspective: 'draft' },
      ]),
    ).rejects.toThrow(VandraError)
    expect(store.snapshot().published).toEqual([])
    expect(seen).toEqual([])
    expect(await store.version!()).toBe('0')
  })
})
