import type { StoredDocument } from '@vandracms/core'
import { afterAll, describe, expect, it } from 'vitest'
import { runLifecycle } from '../../store-sql/test-support/lifecycle.js'
import { runUniqueGuard } from '../../store-sql/test-support/unique.js'
import { type PgPool, poolDriver, postgresStore } from '../src/index.js'
import { closeDatabase, emptyStore, real } from './database.js'

afterAll(closeDatabase)

const doc = (id: string, fields: Record<string, unknown> = {}): StoredDocument => ({
  _id: id,
  _type: 'post',
  _rev: '',
  _createdAt: '2026-12-01T09:30:00.000Z',
  _updatedAt: '2026-12-01T09:30:00.000Z',
  _updatedBy: 'test:1',
  ...fields,
})
const create = (id: string, fields?: Record<string, unknown>) =>
  ({ op: 'create', doc: doc(id, fields), perspective: 'published' }) as const

runLifecycle({ name: real ? 'postgres' : 'postgres (PGlite)', create: () => emptyStore() })
runUniqueGuard({ name: real ? 'postgres' : 'postgres (PGlite)', create: () => emptyStore() })

describe('postgresStore', () => {
  it('needs a url or a pool, and not both', () => {
    expect(() => postgresStore({})).toThrow(/url/)
    expect(() => postgresStore({ url: 'postgres://x', pool: {} as PgPool })).toThrow(/not both/)
  })

  it('declares what it does, including several writers', async () => {
    const store = await emptyStore()
    expect(store.capabilities).toEqual({
      query: true,
      transactions: true,
      drafts: true,
      history: true,
      search: true,
      watch: false,
      version: true,
      concurrentWriters: true,
      aggregate: true,
    })
    await store.close()
  })

  it('lets writers race for one id, and exactly one wins', async () => {
    const store = await emptyStore()
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, n) => store.write([create(`own-${n}`), create('same')])),
    )
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    const ids = []
    for await (const found of store.list(null)) ids.push(found._id)
    expect(ids).toHaveLength(2)

    // Two writers holding the same revision: one replaces, the other is told it changed.
    const [same] = await store.get(['same'])
    const replaced = await Promise.all(
      ['one', 'two'].map((title) =>
        store.write([
          { op: 'replace', doc: doc('same', { title }), perspective: 'published', ifRev: same!._rev },
        ]),
      ),
    )
    expect(replaced.filter((result) => result.ok)).toHaveLength(1)
    expect(replaced.find((result) => !result.ok)?.results[0]).toMatchObject({ code: 'conflict' })
    await store.close()
  })

  it('keeps a string with characters JSON escapes, and numbers as written', async () => {
    const store = await emptyStore()
    const fields = {
      title: 'tab\there "quoted" \\ é 🌍',
      big: 9007199254740991,
      small: 1e-7,
      exp: 1e21,
      neg: -0.5,
    }
    await store.write([create('a', fields)])
    expect((await store.get(['a']))[0]).toMatchObject(fields)
    await store.close()
  })

  it('tries a transaction again when Postgres reports a deadlock, and gives up on other errors', async () => {
    let begun = 0
    const log: string[] = []
    const client = {
      async query(text: string) {
        log.push(text)
        if (text === 'BEGIN') begun++
        return { rows: [], rowCount: 0 }
      },
      release() {
        log.push('release')
      },
    }
    const driver = poolDriver({ query: client.query, connect: async () => client })
    const result = await driver.transaction(async () => {
      if (begun < 3) throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
      return 'done'
    })
    expect(result).toBe('done')
    expect(log.filter((entry) => entry === 'ROLLBACK')).toHaveLength(2)
    expect(log.filter((entry) => entry === 'release')).toHaveLength(3)
    await expect(
      driver.transaction(async () => {
        throw Object.assign(new Error('nope'), { code: '23505' })
      }),
    ).rejects.toThrow('nope')
    expect(begun).toBe(4)
  })

  it('writes placeholders the way Postgres numbers them', async () => {
    const seen: string[] = []
    const pool: PgPool = {
      async query(text) {
        seen.push(text)
        return { rows: [] }
      },
      connect: async () => ({ query: pool.query, release() {} }),
    }
    await poolDriver(pool).all(`SELECT ? AS a, '?' AS b, "c?" FROM t WHERE x = ? AND y = 'it''s ?'`, [1, 2])
    expect(seen).toEqual([`SELECT $1 AS a, '?' AS b, "c?" FROM t WHERE x = $2 AND y = 'it''s ?'`])
  })
})
