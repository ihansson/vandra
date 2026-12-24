import { defineConfig, defineOperation, definePlugin, s } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { MAX_STREAMS_PER_ACTOR } from '../src/events.js'
import { createHandler } from '../src/index.js'
import { EDITOR_TOKEN, LOCAL, makeConfig, post, schema, testAuth } from './fixtures.js'

const quiet = { onError: () => {} }

/** Read server-sent events from a response until `count` events of `name` arrived. */
async function events(response: Response, name: string, count: number, during: () => Promise<void>) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const seen: unknown[] = []
  let buffer = ''
  let started = false
  while (seen.length < count) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end = buffer.indexOf('\n\n')
    while (end !== -1) {
      const chunk = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const event = /^event: (.*)$/m.exec(chunk)?.[1]
      const data = /^data: (.*)$/m.exec(chunk)?.[1]
      if (event === 'ready' && !started) {
        started = true
        await during()
      } else if (event === name && data) seen.push(JSON.parse(data))
      end = buffer.indexOf('\n\n')
    }
  }
  await reader.cancel()
  return seen
}

describe('GET /v1/events', () => {
  it('holds only so many streams open for one caller, and frees a place when one closes', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', ...quiet })
    const open: Response[] = []
    for (let n = 0; n < MAX_STREAMS_PER_ACTOR; n++)
      open.push(await handler(new Request(`${LOCAL}/v1/events`)))
    expect(open.every((response) => response.status === 200)).toBe(true)
    const over = await handler(new Request(`${LOCAL}/v1/events`))
    expect([over.status, over.headers.get('retry-after')]).toEqual([429, '5'])
    await open[0]!.body!.cancel()
    const again = await handler(new Request(`${LOCAL}/v1/events`))
    expect(again.status).toBe(200)
    for (const response of [...open.slice(1), again]) await response.body!.cancel()
  })

  it('sends the ids of documents changed through the server, gathered into one event', async () => {
    const handler = createHandler(makeConfig(), { mode: 'local', ...quiet })
    const response = await handler(new Request(`${LOCAL}/v1/events`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const seen = await events(response, 'change', 1, async () => {
      const create = (id: string) =>
        handler(post(`${LOCAL}/v1/op/documents.create`, { type: 'person', id, document: { name: id } }))
      await Promise.all([create('ada'), create('grace')])
    })
    expect(seen).toHaveLength(1)
    expect((seen[0] as { ids: string[] }).ids.sort()).toEqual(['ada', 'grace'])
    await handler.close()
  })

  it('sends a caller only what it can read', async () => {
    const handler = createHandler(
      defineConfig({ schema, store: memoryStore(), plugins: [testAuth], publicRead: true }),
      { mode: 'hosted', ...quiet },
    )
    const editor = { Authorization: `Bearer ${EDITOR_TOKEN}` }
    // Anonymous: published content only, so a new draft is not news.
    const response = await handler(new Request(`${LOCAL}/v1/events`))
    expect(response.status).toBe(200)
    const seen = await events(response, 'change', 1, async () => {
      await handler(
        post(
          `${LOCAL}/v1/op/documents.create`,
          { type: 'person', id: 'draft', document: { name: 'D' } },
          editor,
        ),
      )
      await handler(
        post(
          `${LOCAL}/v1/op/documents.create`,
          { type: 'person', id: 'shown', document: { name: 'S' } },
          editor,
        ),
      )
      await handler(post(`${LOCAL}/v1/op/documents.publish`, { documents: [{ id: 'shown' }] }, editor))
    })
    expect(seen).toEqual([{ ids: ['shown'] }])
    await handler.close()
  })

  it('sends a change kept about a document, such as a comment, only to those who read drafts', async () => {
    // Stands in for a plugin such as comments, whose writes are to documents of its own.
    const notes = definePlugin({
      name: 'notes',
      prefix: 'notes',
      operations: [
        defineOperation({
          name: 'notes.touch',
          description: 'Say that something kept about a document changed.',
          input: s.object({ id: s.string() }),
          output: s.object({}),
          permission: 'documents.readDrafts',
          mutates: true,
          async run(ctx, input) {
            ctx.changed([input.id])
            return {}
          },
        }),
      ],
    })
    const handler = createHandler(
      defineConfig({ schema, store: memoryStore(), plugins: [testAuth, notes], publicRead: true }),
      { mode: 'hosted', ...quiet },
    )
    const editor = { Authorization: `Bearer ${EDITOR_TOKEN}` }
    const pause = () => new Promise((resolve) => setTimeout(resolve, 150))
    const run = (name: string, input: unknown) => handler(post(`${LOCAL}/v1/op/${name}`, input, editor))
    await run('documents.create', { type: 'person', id: 'shown', document: { name: 'S' } })
    await run('documents.publish', { documents: [{ id: 'shown' }] })

    const anonymous = await events(
      await handler(new Request(`${LOCAL}/v1/events`)),
      'change',
      1,
      async () => {
        await run('notes.touch', { id: 'shown' })
        await pause()
        await run('documents.create', { type: 'person', id: 'later', document: { name: 'L' } })
        await run('documents.publish', { documents: [{ id: 'later' }] })
      },
    )
    // The note about "shown" never reached it: the first news is the next published document.
    expect(anonymous).toEqual([{ ids: ['later'] }])

    const forEditor = await events(
      await handler(new Request(`${LOCAL}/v1/events`, { headers: editor })),
      'change',
      1,
      async () => {
        await run('notes.touch', { id: 'shown' })
      },
    )
    expect(forEditor).toEqual([{ ids: ['shown'] }])
    await handler.close()
  })

  it('lets the site named in the preview settings listen from its origin', async () => {
    const site = 'http://localhost:3000'
    const config = defineConfig({
      ...makeConfig(),
      preview: { urls: { post: () => '/' }, origin: site },
    })
    const handler = createHandler(config, { mode: 'local', ...quiet })
    const response = await handler(new Request(`${LOCAL}/v1/events`, { headers: { Origin: site } }))
    expect(response.headers.get('access-control-allow-origin')).toBe(site)
    await response.body?.cancel()
    // Everything else still needs the origin in `origins`.
    const other = await handler(post(`${LOCAL}/v1/op/system.info`, {}, { Origin: site }))
    expect(other.status).toBe(403)
    expect(other.headers.get('access-control-allow-origin')).toBeNull()
    await handler.close()
  })
})
