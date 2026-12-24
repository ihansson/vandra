import { defineConfig, definePlugin, type WaitUntil } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { createHandler } from '../src/index.js'
import { LOCAL, post, schema } from './fixtures.js'

const kept: Promise<unknown>[] = []
const watcher = definePlugin({
  name: 'watcher',
  hooks: { committed: (_event, call) => call.waitUntil(Promise.resolve('sent')) },
  routes: {
    '/plugins/watcher': (request, context) => {
      context.waitUntil?.(Promise.resolve('route'))
      return new Response(request.method)
    },
  },
})
const config = () => defineConfig({ schema, store: memoryStore(), plugins: [watcher] })
const create = () =>
  post(`${LOCAL}/v1/op/documents.create`, { type: 'person', id: 'ada', document: { name: 'Ada' } })

describe('waitUntil', () => {
  it('passes the per-request one to hooks and routes', async () => {
    kept.length = 0
    const handler = createHandler(config(), { mode: 'local', onError: () => {} })
    const waitUntil: WaitUntil = (promise) => kept.push(promise)
    expect((await handler(create(), { waitUntil })).status).toBe(200)
    expect(await Promise.all(kept)).toEqual(['sent'])
    expect((await handler(new Request(`${LOCAL}/plugins/watcher`), { waitUntil })).status).toBe(200)
    expect(kept).toHaveLength(2)
  })

  it('falls back to the one in the options', async () => {
    kept.length = 0
    const handler = createHandler(config(), {
      mode: 'local',
      onError: () => {},
      waitUntil: (promise) => kept.push(promise),
    })
    await handler(create())
    expect(kept).toHaveLength(1)
  })
})

describe('the origin rule on plugin routes', () => {
  it('refuses a cookie write from another site', async () => {
    const handler = createHandler(config(), { mode: 'local', onError: () => {} })
    const answer = await handler(
      new Request(`${LOCAL}/plugins/watcher`, {
        method: 'POST',
        headers: { cookie: 'vandra=1', origin: 'https://evil.test' },
      }),
    )
    expect(answer.status).toBe(403)
  })
})
