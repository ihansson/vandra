import { describe, expect, it } from 'vitest'
import { createQueryEngine, type Query } from '../../src/index.js'
import { schema } from '../fixtures/schema.js'
import { doc, testStore } from './fixtures.js'

describe('at 10,000 documents', () => {
  it('answers a filtered, sorted, paged query with a reference', async () => {
    const people = Array.from({ length: 100 }, (_unused, at) =>
      doc(`person-${at}`, 'person', { name: `Person ${at}` }),
    )
    const posts = Array.from({ length: 10_000 }, (_unused, at) =>
      doc(`post-${String(at).padStart(5, '0')}`, 'post', {
        _locale: at % 2 ? 'en' : 'de',
        title: `Post ${at}`,
        slug: `post-${at}`,
        rating: at % 7,
        status: at % 3 ? 'done' : 'idea',
        publishedAt: new Date(Date.UTC(2026, 0, 1) + at * 60_000).toISOString(),
        author: { _ref: `person-${at % 100}` },
      }),
    )
    const engine = createQueryEngine({
      schema,
      store: testStore({ published: [...people, ...posts], drafts: [] }),
    })
    const query: Query = {
      from: 'post',
      where: { status: 'done', rating: { gte: 3 }, author: { name: { startsWith: 'Person 1' } } },
      select: { title: true, author: { name: true } },
      orderBy: [{ field: 'publishedAt', direction: 'desc' }],
      locale: { code: 'en' },
      limit: 10,
      count: true,
    }
    await engine.execute(query)
    const started = performance.now()
    const response = await engine.execute(query)
    const elapsed = performance.now() - started
    expect(response.items).toHaveLength(10)
    expect(response.count).toBeGreaterThan(100)
    expect(response.items[0]).toEqual({ title: 'Post 9917', author: { name: 'Person 17' } })
    // The design target is 50 ms. The limit here is loose so a busy CI machine does not fail it.
    expect(elapsed).toBeLessThan(500)
    console.info(`10,000 documents: ${elapsed.toFixed(1)} ms after warm-up`)
  })
})
