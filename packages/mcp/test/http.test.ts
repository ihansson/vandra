/**
 * MCP over streamable HTTP: a real MCP client talks to `createMcpHandler`
 * through a fetch that calls the handler directly, with a token auth plugin.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  type Actor,
  createHost,
  definePlugin,
  defineSchema,
  defineType,
  f,
  VandraError,
} from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { createMcpHandler, type McpHttpOptions } from '../src/index.js'

const schema = defineSchema({
  types: [
    defineType({ name: 'page', fields: { title: f.string().required() } }),
    defineType({ name: 'submission', fields: { message: f.string() } }),
  ],
})

const TOKENS: Record<string, Actor> = {
  'tok-write': { id: 'token:writer', kind: 'agent', name: 'Writer bot', claims: { scope: 'write' } },
  'tok-read': { id: 'token:reader', kind: 'agent', claims: { scope: 'read' } },
  'tok-pages': { id: 'token:pages', kind: 'agent', claims: { scope: 'draft', types: ['page'] } },
}

const tokens = definePlugin({
  name: 'tokens',
  auth: {
    authenticate(request) {
      const header = request.headers.get('authorization')
      if (!header) return null
      const actor = TOKENS[header.replace(/^Bearer /, '')]
      if (!actor) throw new VandraError('unauthenticated', 'That token is not valid.')
      return actor
    },
  },
})

const URL_BASE = 'https://cms.example.com/mcp'

function setup(mode: 'local' | 'hosted' = 'hosted', options: McpHttpOptions = {}) {
  const host = createHost(
    {
      schema,
      store: memoryStore(),
      plugins: mode === 'hosted' ? [tokens] : [],
      origins: ['https://studio.example.com'],
    },
    { mode, localActor: { id: 'local', kind: 'person', name: 'Ada', claims: {} } },
  )
  const handler = createMcpHandler(host, { onError: () => {}, ...options })
  async function client(token?: string, url = URL_BASE) {
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
      fetch: (input, init) => handler(new Request(input, init)),
    })
    const c = new Client({ name: 'test-agent', version: '1.0.0' })
    await c.connect(transport)
    return c
  }
  const raw = (init: RequestInit & { url?: string } = {}) =>
    handler(
      new Request(init.url ?? URL_BASE, {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...init.headers,
        },
      }),
    )
  return { host, handler, client, raw }
}

const names = async (c: Client) => (await c.listTools()).tools.map((tool) => tool.name)

describe('createMcpHandler', () => {
  it('serves tools to an authenticated actor and records it on writes', async () => {
    const { client, host } = setup()
    const c = await client('tok-write')
    expect(await names(c)).toEqual(
      expect.arrayContaining(['documents_create', 'documents_publish', 'documents_delete']),
    )
    const result = await c.callTool({
      name: 'documents_create',
      arguments: { type: 'page', document: { title: 'Hi' } },
    })
    expect(result.isError).not.toBe(true)
    const created = JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    const history = (await host.core.call(
      'documents.history',
      { id: created.document?._id ?? created._id },
      { actor: TOKENS['tok-write']! },
    )) as { entries?: Array<{ actor: string }> }
    expect(JSON.stringify(history)).toContain('token:writer')
  })

  it('filters the tool list per actor', async () => {
    const { client } = setup()
    const reader = await names(await client('tok-read'))
    expect(reader).toContain('documents_query')
    expect(reader).not.toContain('documents_create')
    expect(reader).not.toContain('documents_publish')

    const drafter = await names(await client('tok-pages'))
    expect(drafter).toContain('documents_create')
    expect(drafter).not.toContain('documents_publish')
  })

  it('hides tools the actor lacks, also when called by name', async () => {
    const { client } = setup()
    const c = await client('tok-read')
    const result = await c.callTool({ name: 'documents_create', arguments: { type: 'page', document: {} } })
    expect(result.isError).toBe(true)
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain('forbidden')
  })

  it('keeps types a token cannot read out of its schema', async () => {
    const { client } = setup()
    const c = await client('tok-pages')
    const create = (await c.listTools()).tools.find((tool) => tool.name === 'documents_create')!
    expect(create.description).toContain('- page')
    expect(create.description).not.toContain('submission')
  })

  it('answers 401 with a Bearer challenge without credentials or with a bad token', async () => {
    const { raw } = setup()
    const anonymous = await raw()
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('www-authenticate')).toMatch(/^Bearer/)
    const wrong = await raw({ headers: { Authorization: 'Bearer nope' } })
    expect(wrong.status).toBe(401)
    expect((await wrong.json()).error.message).toBe('That token is not valid.')
  })

  it('lets anonymous readers in when asked to', async () => {
    const { client } = setup('hosted', { allowAnonymous: true })
    const tools = await names(await client())
    expect(tools).not.toContain('documents_create')
  })

  it('is stateless: GET and DELETE are 405, and no session id is issued', async () => {
    const { raw } = setup()
    expect((await raw({ method: 'GET', body: null })).status).toBe(405)
    expect((await raw({ method: 'DELETE', body: null })).status).toBe(405)
    const ok = await raw({
      headers: { Authorization: 'Bearer tok-read' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
      }),
    })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('mcp-session-id')).toBeNull()
  })

  it('refuses origins the config does not list, and gives CORS headers to those it does', async () => {
    const { raw, handler } = setup()
    const evil = await raw({ headers: { Authorization: 'Bearer tok-read', Origin: 'https://evil.example' } })
    expect(evil.status).toBe(403)
    const pre = await handler(
      new Request(URL_BASE, {
        method: 'OPTIONS',
        headers: { Origin: 'https://studio.example.com', 'Access-Control-Request-Method': 'POST' },
      }),
    )
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://studio.example.com')
    expect(pre.headers.get('access-control-allow-headers')).toContain('Mcp-Protocol-Version')
  })

  it('refuses an oversized body with 413', async () => {
    const { raw } = setup('hosted', { maxBodySize: 100 })
    const res = await raw({
      headers: { Authorization: 'Bearer tok-read' },
      body: JSON.stringify({ pad: 'x'.repeat(500) }),
    })
    expect(res.status).toBe(413)
  })

  describe('local mode', () => {
    it('acts as the local user, recorded as an agent', async () => {
      const { client, host } = setup('local')
      const c = await client(undefined, 'http://localhost:4321/mcp')
      expect(await names(c)).toContain('documents_publish')
      const result = await c.callTool({
        name: 'documents_create',
        arguments: { type: 'page', document: { title: 'x' } },
      })
      expect(result.isError).not.toBe(true)
      const local = await host.authenticate(new Request('http://localhost/'))
      expect(local.id).toBe('local')
      expect((result.content as Array<{ text: string }>)[0]!.text).toContain('local:mcp')
    })

    it('refuses a Host header that is not localhost', async () => {
      const { raw } = setup('local')
      const res = await raw({ url: 'http://attacker.example/mcp' })
      expect(res.status).toBe(403)
    })
  })
})
