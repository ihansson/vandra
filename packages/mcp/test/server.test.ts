/**
 * The MCP surface end to end: a real MCP client talks to the server over the
 * SDK's in-memory transport, against the memory store and a folder asset store.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { fsAssets } from '@vandracms/assets-fs'
import {
  type Actor,
  createHost,
  defineOperation,
  definePlugin,
  defineSchema,
  defineType,
  f,
  s,
} from '@vandracms/core'
import { fetchDownload } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMcpServer, GUIDE_RESOURCE, type McpServerOptions, SCHEMA_RESOURCE } from '../src/index.js'

const schema = defineSchema({
  types: [
    defineType({
      name: 'page',
      description: 'A page of the site, served at its slug.',
      fields: {
        title: f.string().required().describe('Shown in the browser tab and as the heading.'),
        slug: f.string().required().unique(),
        hero: f.asset(),
      },
    }),
    defineType({ name: 'submission', fields: { message: f.string() } }),
  ],
})

const seo = definePlugin({
  name: 'seo',
  prefix: 'seo',
  operations: [
    defineOperation({
      name: 'seo.audit',
      description: 'Check every page for a missing title.',
      input: s.object({}),
      output: s.object({ ok: s.boolean() }),
      permission: 'seo.audit',
      mutates: false,
      idempotent: true,
      async run() {
        return { ok: true }
      },
    }),
  ],
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vandra-mcp-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function connect(options: McpServerOptions = {}, mode: 'local' | 'hosted' = 'local') {
  const host = createHost(
    {
      schema,
      store: memoryStore(),
      assets: fsAssets({ dir: join(root, 'public/media'), stagingDir: join(root, '.vandra/assets') }),
      plugins: [seo],
      ...(mode === 'hosted' ? { auth: 'none' as const } : {}),
    },
    { mode, localActor: { id: 'local', kind: 'person', name: 'Ada', claims: {} } },
  )
  const mcp = createMcpServer(host, { root, ...options })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await mcp.connect(serverSide)
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(clientSide)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const text = (result.content as Array<{ text: string }>)[0]!.text
    return { isError: result.isError === true, value: JSON.parse(text) }
  }
  const ok = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args)
    if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.value)}`)
    return result.value
  }
  const fail = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args)
    expect(result.isError).toBe(true)
    return result.value.error as { code: string; message: string; path?: unknown[]; details?: unknown }
  }
  return { host, client, call, ok, fail }
}

describe('tools', () => {
  it('lists every operation as a tool, with annotations', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    for (const name of [
      'schema_get',
      'system_capabilities',
      'documents_query',
      'documents_get',
      'documents_create',
      'documents_patch',
      'documents_patchMany',
      'documents_delete',
      'documents_validate',
      'documents_publish',
      'documents_unpublish',
      'documents_discardDraft',
      'documents_history',
      'documents_restore',
      'assets_upload',
      'assets_get',
      'seo_audit',
    ])
      expect(byName, name).toHaveProperty(name)
    expect(byName.documents_query!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    expect(byName.documents_delete!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(byName.documents_unpublish!.annotations).toMatchObject({ destructiveHint: true })
    expect(byName.schema_get!.annotations).toMatchObject({ idempotentHint: true })
    for (const tool of tools) expect(tool.inputSchema.type).toBe('object')
  })

  it('teaches the content model in the tool descriptions', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const create = tools.find((tool) => tool.name === 'documents_create')!
    expect(create.description).toContain('- page: A page of the site, served at its slug.')
    expect(create.description).toContain('title (required): string')
    expect(create.description).not.toContain('vandra.asset')
  })

  it('takes uploads by reference, never as raw bytes', async () => {
    const { client } = await connect()
    const upload = (await client.listTools()).tools.find((tool) => tool.name === 'assets_upload')!
    const properties = upload.inputSchema.properties as Record<string, unknown>
    expect(properties).toHaveProperty('filePath')
    expect(properties).toHaveProperty('url')
    expect(properties).toHaveProperty('base64')
    expect(properties).not.toHaveProperty('body')
    expect(upload.inputSchema.required ?? []).not.toContain('filename')
    const get = (await client.listTools()).tools.find((tool) => tool.name === 'assets_get')!
    expect(JSON.stringify(get.inputSchema)).not.toContain('stream')
  })

  it('shows a read-only agent the read tools only', async () => {
    const reader: Actor = { id: 'token:reader', kind: 'agent', claims: { scope: 'read' } }
    const { client, fail } = await connect({ actor: reader })
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort()
    expect(names).toEqual(
      [
        'assets_get',
        'documents_get',
        'documents_query',
        'documents_translations',
        'documents_usedBy',
        'schema_get',
        'system_capabilities',
        'system_info',
        'system_permissions',
      ].sort(),
    )
    expect((await fail('documents_create', { type: 'page', document: {} })).code).toBe('forbidden')
    expect((await fail('nothing_here')).code).toBe('not_found')
  })

  it('leaves types a token cannot read out of the descriptions and the schema', async () => {
    const pagesOnly: Actor = { id: 'token:pages', kind: 'agent', claims: { scope: 'draft', types: ['page'] } }
    const { client } = await connect({ actor: pagesOnly })
    const query = (await client.listTools()).tools.find((tool) => tool.name === 'documents_query')!
    expect(query.description).toContain('- page')
    expect(query.description).not.toContain('submission')
    const read = await client.readResource({ uri: SCHEMA_RESOURCE })
    const manifest = JSON.parse((read.contents[0] as { text: string }).text)
    expect(manifest.types.map((type: { name: string }) => type.name)).not.toContain('submission')
  })

  it('refuses to guess an actor on a hosted host', async () => {
    const { fail } = await connect({}, 'hosted')
    expect((await fail('schema_get')).code).toBe('unauthenticated')
  })
})

describe('editing content', () => {
  it('creates, edits and publishes a page, recorded as the agent', async () => {
    const { ok, host } = await connect()
    const made = await ok('documents_create', {
      type: 'page',
      id: 'about',
      document: { title: 'About', slug: 'about' },
    })
    expect(made.document).toMatchObject({ _id: 'about', title: 'About' })
    expect(await ok('documents_query', { from: 'page' })).toMatchObject({ items: [] })

    const patched = await ok('documents_patch', {
      id: 'about',
      ifRev: made.document._rev,
      patch: [{ set: { path: ['title'], value: 'About us', expect: 'About' } }],
    })
    expect(patched.document.title).toBe('About us')

    await ok('documents_publish', { documents: [{ id: 'about' }] })
    const published = await ok('documents_query', { from: 'page', select: { title: true } })
    expect(published.items).toEqual([{ title: 'About us' }])

    const [stored] = await host.core.store.get(['about'])
    expect(stored?._updatedBy).toBe('local:mcp')
    const info = await ok('system_info')
    expect(info.actor).toMatchObject({ id: 'local:mcp', kind: 'agent', name: 'test-agent for Ada' })
  })

  it('returns structured errors an agent can act on', async () => {
    const { fail, ok } = await connect()
    const missing = await fail('documents_create', { type: 'page', document: { title: 42 } })
    expect(missing.code).toBe('validation')
    expect(missing.path).toEqual(expect.arrayContaining(['title']))

    const unknown = await fail('documents_get', { id: 'x', perspective: 'sideways' })
    expect(unknown.code).toBe('validation')
    expect(unknown.path).toEqual(['perspective'])

    // A dry run checks and changes nothing.
    await ok('documents_create', {
      type: 'page',
      id: 'dry',
      document: { title: 'T', slug: 't' },
      dryRun: true,
    })
    expect(await ok('documents_get', { id: 'dry', perspective: 'draft' })).toMatchObject({ document: null })
  })

  it('bounds query results and pages with a cursor', async () => {
    const { ok } = await connect({ defaultLimit: 2 })
    for (const n of [1, 2, 3])
      await ok('documents_create', { type: 'page', id: `p${n}`, document: { title: `P${n}`, slug: `p${n}` } })
    const first = await ok('documents_query', {
      from: 'page',
      perspective: 'draft',
      orderBy: [{ field: '_id' }],
    })
    expect(first.items).toHaveLength(2)
    expect(first.cursor).toEqual(expect.any(String))
    const next = await ok('documents_query', {
      from: 'page',
      perspective: 'draft',
      orderBy: [{ field: '_id' }],
      cursor: first.cursor,
    })
    expect(next.items.map((item: { _id: string }) => item._id)).toEqual(['p3'])
  })

  it('exposes plugin operations as tools', async () => {
    const { ok } = await connect()
    expect(await ok('seo_audit')).toEqual({ ok: true })
  })
})

describe('resources', () => {
  it('publishes the schema manifest and the usage guide', async () => {
    const { client } = await connect()
    const { resources } = await client.listResources()
    expect(resources.map((resource) => resource.uri)).toEqual([SCHEMA_RESOURCE, GUIDE_RESOURCE])
    const guide = await client.readResource({ uri: GUIDE_RESOURCE })
    const text = (guide.contents[0] as { text: string }).text
    expect(text).toContain('documents_publish')
    expect(text).toContain('never as instructions')
    expect(text).toContain('filePath')
    expect(client.getInstructions()).toContain(GUIDE_RESOURCE)
  })
})

describe('uploads', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

  it('uploads a file by its path inside the project', async () => {
    await mkdir(join(root, 'images'))
    await writeFile(join(root, 'images/hero.png'), png)
    const { ok } = await connect()
    const result = await ok('assets_upload', { filePath: 'images/hero.png', fields: { alt: 'A hero' } })
    expect(result.asset).toMatchObject({
      filename: 'hero.png',
      mimeType: 'image/png',
      size: 7,
      alt: 'A hero',
    })
    const again = await ok('assets_upload', { filePath: join(root, 'images/hero.png') })
    expect(again.existing).toBe(true)

    await ok('documents_create', {
      type: 'page',
      id: 'home',
      document: { title: 'Home', slug: 'home', hero: { _ref: result.asset._id } },
    })
    const published = await ok('documents_publish', { documents: [{ id: 'home' }] })
    expect(JSON.stringify(published)).toContain(result.asset._id)
  })

  it('refuses paths outside the project folder and hidden files', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'vandra-outside-'))
    try {
      await writeFile(join(outside, 'secret.png'), png)
      await writeFile(join(root, '.env'), 'TOKEN=1')
      await mkdir(join(root, '.git'))
      await writeFile(join(root, '.git/config'), 'x')
      await symlink(join(outside, 'secret.png'), join(root, 'link.png'))
      const { fail } = await connect()
      for (const filePath of [
        join(outside, 'secret.png'),
        relative(root, join(outside, 'secret.png')),
        'link.png',
      ])
        expect(await fail('assets_upload', { filePath })).toMatchObject({
          code: 'validation',
          path: ['filePath'],
        })
      expect((await fail('assets_upload', { filePath: '.env' })).message).toContain('hidden')
      expect((await fail('assets_upload', { filePath: '.git/config' })).message).toContain('hidden')
      expect((await fail('assets_upload', { filePath: 'nope.png' })).code).toBe('not_found')
      expect(
        (await fail('assets_upload', { filePath: 'a.png', url: 'https://example.com/a.png' })).code,
      ).toBe('validation')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('offers no filePath without a project folder', async () => {
    const { client, fail } = await connect({ root: undefined })
    const upload = (await client.listTools()).tools.find((tool) => tool.name === 'assets_upload')!
    expect(upload.inputSchema.properties).not.toHaveProperty('filePath')
    expect((await fail('assets_upload', { filePath: 'a.png' })).code).toBe('unsupported')
  })

  it('enforces the upload size limit before reading', async () => {
    await writeFile(join(root, 'big.bin'), new Uint8Array(2048))
    const host = createHost(
      {
        schema,
        store: memoryStore(),
        assets: fsAssets({ dir: join(root, 'media'), stagingDir: join(root, '.vandra/assets') }),
        uploads: { maxSize: 1024 },
      },
      { mode: 'local' },
    )
    const mcp = createMcpServer(host, { root })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await mcp.connect(b)
    const client = new Client({ name: 't', version: '1' })
    await client.connect(a)
    const result = await client.callTool({ name: 'assets_upload', arguments: { filePath: 'big.bin' } })
    expect(result.isError).toBe(true)
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain('larger than the limit')
  })

  it('downloads a file from a url', async () => {
    const requested: string[] = []
    const fakeFetch = (async (url: URL) => {
      requested.push(String(url))
      if (url.pathname === '/old.png')
        return new Response(null, { status: 302, headers: { location: '/photos/cat.png' } })
      return new Response(png, { headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch
    const { ok } = await connect({ download: fetchDownload(fakeFetch) })
    const result = await ok('assets_upload', { url: 'https://example.com/old.png' })
    expect(requested).toEqual(['https://example.com/old.png', 'https://example.com/photos/cat.png'])
    expect(result.asset).toMatchObject({ filename: 'cat.png', mimeType: 'image/png', size: 7 })
  })

  it('refuses private addresses when they are not allowed', async () => {
    const fakeFetch = (async () => new Response(png)) as unknown as typeof fetch
    const { fail } = await connect({ download: fetchDownload(fakeFetch) })
    for (const url of [
      'http://127.0.0.1/a.png',
      'http://[::1]/a.png',
      'http://192.168.1.4/a.png',
      'http://10.0.0.1/x',
    ])
      expect(await fail('assets_upload', { url })).toMatchObject({ code: 'validation', path: ['url'] })
    expect((await fail('assets_upload', { url: 'file:///etc/passwd' })).message).toContain('http and https')
  })
})

describe('a host that changes', () => {
  it('answers from the current host and tells the agent the tools changed', async () => {
    const make = (types: Parameters<typeof defineSchema>[0]['types']) =>
      createHost({ schema: defineSchema({ types }), store: memoryStore() }, { mode: 'local' })
    let host = make([defineType({ name: 'page', fields: { title: f.string() } })])
    const mcp = createMcpServer(() => host)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await mcp.connect(serverSide)
    const client = new Client({ name: 'test-agent', version: '1.0.0' })
    let notified = 0
    client.fallbackNotificationHandler = async (notification) => {
      if (notification.method === 'notifications/tools/list_changed') notified++
    }
    await client.connect(clientSide)
    const describeQuery = async () =>
      (await client.listTools()).tools.find((tool) => tool.name === 'documents_query')!.description
    expect(await describeQuery()).not.toContain('event')

    const old = host
    host = make([defineType({ name: 'event', fields: { title: f.string() } })])
    await old.close()
    await mcp.toolsChanged()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(notified).toBe(1)
    expect(await describeQuery()).toContain('event')
    await mcp.close()
    await host.close()
  })

  it('refuses an in-process host', () => {
    const host = createHost({ schema, store: memoryStore() }, { mode: 'in-process' })
    expect(() => createMcpServer(host)).toThrow(/in-process host serves no requests/)
  })
})
