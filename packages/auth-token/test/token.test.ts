import {
  type Actor,
  createHost,
  definePlugin,
  defineSchema,
  defineType,
  f,
  VandraError,
} from '@vandracms/core'
import { createHandler } from '@vandracms/server'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { hashToken, newToken, parseToken, tokenAuth } from '../src/index.js'
import { tokenSchema } from '../src/schema.js'

const schema = defineSchema({
  types: [
    defineType({ name: 'post', fields: { title: f.string().required() } }),
    defineType({ name: 'form', fields: { email: f.string() } }),
  ],
  plugins: [tokenSchema()],
})
const owner: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }

function setup(options: Parameters<typeof tokenAuth>[0] = {}, drafts = true) {
  const host = createHost(
    { schema, store: memoryStore({ capabilities: { drafts } }), plugins: [tokenAuth(options)] },
    { mode: 'hosted' },
  )
  const as = (actor: Actor) => (name: string, input: unknown) => host.core.call(name, input, { actor })
  const bearer = (token: string) =>
    new Request('https://cms.example.com/v1/op/x', { headers: { authorization: `Bearer ${token}` } })
  const make = async (input: Record<string, unknown>) =>
    (await as(owner)('authToken.create', { name: 'Agent', ...input })) as {
      token: string
      info: { id: string; scope: string; types?: string[] }
    }
  return { host, as, bearer, make }
}

describe('token format', () => {
  it('makes tokens that parse back to their id and hash the same every time', async () => {
    const token = newToken('tok-abc')
    expect(token).toMatch(/^vat_tok-abc_[A-Za-z0-9_-]{43}$/)
    expect(parseToken(token)).toBe('tok-abc')
    expect(parseToken('vat_tok-abc_short')).toBeUndefined()
    expect(parseToken(`vat_Tok_${'a'.repeat(43)}`)).toBeUndefined()
    expect(await hashToken(token)).toBe(await hashToken(token))
    expect(await hashToken(token)).toMatch(/^sha256:[0-9a-f]{64}$/)
  })
})

describe('stored tokens', () => {
  it('defaults to draft scope and authenticates as an agent with the scope in its claims', async () => {
    const { host, bearer, make } = setup()
    const { token, info } = await make({})
    expect(info.scope).toBe('draft')
    const actor = await host.authenticate(bearer(token))
    expect(actor).toMatchObject({
      id: `token:${info.id}`,
      kind: 'agent',
      name: 'Agent',
      claims: { scope: 'draft', token: info.id },
    })
    expect(actor.claims.types).toBeUndefined()
  })

  it('stores only a hash of the token', async () => {
    const { host, make } = setup()
    const { token, info } = await make({})
    const [doc] = await host.core.store.get([info.id], { perspective: 'published' })
    expect(doc).toMatchObject({ _type: 'authToken.token', hash: await hashToken(token), createdBy: owner.id })
    expect(JSON.stringify(doc)).not.toContain(token.slice(-43))
  })

  it('refuses a wrong secret, a token that does not exist and one that is malformed, the same way', async () => {
    const { host, bearer, make } = setup()
    const { token, info } = await make({})
    const wrong = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`
    for (const bad of [wrong, newToken('tok-missing'), 'vat_nonsense', `vat_${info.id}_x`]) {
      const error = await host.authenticate(bearer(bad)).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(VandraError)
      expect(error).toMatchObject({ code: 'unauthenticated', message: expect.stringContaining('not valid') })
    }
  })

  it('leaves other bearer tokens and requests with no token to the next plugin', async () => {
    const { host, bearer } = setup()
    const plugin = host.config.plugins[0]!
    const context = { core: host.core, mode: host.mode, authenticate: host.authenticate }
    expect(await plugin.auth!.authenticate(bearer('something-else'), context)).toBeNull()
    expect(await plugin.auth!.authenticate(new Request('https://cms.example.com/'), context)).toBeNull()
    expect(
      await plugin.auth!.authenticate(
        new Request('https://cms.example.com/', { headers: { authorization: 'Basic dmF0Xw==' } }),
        context,
      ),
    ).toBeNull()
  })

  it('never reads a token from the query string', async () => {
    const { host, make } = setup()
    const { token } = await make({})
    const actor = await host.authenticate(
      new Request(`https://cms.example.com/v1/query?token=${token}&access_token=${token}`),
    )
    expect(actor.id).toBe('anonymous')
  })

  it('stops a revoked token at once and keeps its name for history', async () => {
    const { host, as, bearer, make } = setup()
    const { token, info } = await make({})
    await as(owner)('authToken.revoke', { id: info.id })
    await expect(host.authenticate(bearer(token))).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(await host.resolveActors([`token:${info.id}`])).toEqual([
      { id: `token:${info.id}`, name: 'Agent' },
    ])
    // Revoking twice is harmless.
    await expect(as(owner)('authToken.revoke', { id: info.id })).resolves.toMatchObject({
      info: { id: info.id },
    })
    await expect(as(owner)('authToken.revoke', { id: 'tok-missing' })).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('stops an expired token', async () => {
    let clock = Date.parse('2026-12-14T00:00:00.000Z')
    const { host, bearer, make } = setup({ now: () => clock })
    const { token } = await make({ expiresInDays: 1 })
    await expect(host.authenticate(bearer(token))).resolves.toMatchObject({ kind: 'agent' })
    clock += 86_400_000
    await expect(host.authenticate(bearer(token))).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('lists tokens without their hashes', async () => {
    const { as, make } = setup()
    await make({ name: 'One', scope: 'read' })
    await make({ name: 'Two', scope: 'write', types: ['post'] })
    const { tokens } = (await as(owner)('authToken.list', {})) as { tokens: Array<Record<string, unknown>> }
    expect(tokens.map((t) => [t.name, t.scope, t.types]).sort()).toEqual([
      ['One', 'read', undefined],
      ['Two', 'write', ['post']],
    ])
    expect(JSON.stringify(tokens)).not.toContain('sha256')
  })

  it('refuses types that are not in the schema, including its own', async () => {
    const { make } = setup()
    await expect(make({ types: ['nope'] })).rejects.toMatchObject({ code: 'validation', path: ['types'] })
    await expect(make({ types: ['authToken.token'] })).rejects.toMatchObject({ code: 'validation' })
  })

  it('lets no token manage tokens, whatever its scope', async () => {
    const { host, as, bearer, make } = setup()
    for (const scope of ['read', 'draft', 'write']) {
      const { token } = await make({ scope })
      const agent = await host.authenticate(bearer(token))
      for (const op of ['authToken.create', 'authToken.list'])
        await expect(as(agent)(op, op === 'authToken.create' ? { name: 'More' } : {})).rejects.toMatchObject({
          code: 'forbidden',
        })
    }
    await expect(host.core.call('authToken.list', {})).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('hides token documents from everyone else, people included', async () => {
    const { as, make } = setup()
    const { info } = await make({})
    const person = as(owner)
    const listed = await person('documents.query', { from: 'authToken.token' }).catch(() => ({ items: [] }))
    expect(listed).toEqual({ items: [] })
    const got = await person('documents.get', { id: info.id }).catch((e: unknown) => e)
    expect(got instanceof VandraError || (got as { document: unknown }).document === null).toBe(true)
    await expect(
      person('documents.patch', { id: info.id, patch: [{ set: { path: ['scope'], value: 'write' } }] }),
    ).rejects.toBeInstanceOf(VandraError)
    await expect(
      person('documents.create', {
        type: 'authToken.token',
        document: { name: 'x', hash: 'sha256:0', scope: 'write' },
      }),
    ).rejects.toBeInstanceOf(VandraError)
    const { types } = (await person('schema.get', {})) as { types: Array<{ name: string }> }
    expect(types.map((t) => t.name)).not.toContain('authToken.token')
  })

  it('applies the scope and types through the default access policy', async () => {
    const { host, as, bearer, make } = setup()
    await as(owner)('documents.create', { type: 'post', id: 'p1', document: { title: 'One' } })
    await as(owner)('documents.create', { type: 'form', id: 'f1', document: { email: 'a@b.c' } })
    await as(owner)('documents.publish', { documents: [{ id: 'p1' }, { id: 'f1' }] })

    const reader = await host.authenticate(bearer((await make({ scope: 'read', types: ['post'] })).token))
    const read = as(reader)
    expect(((await read('documents.query', { from: 'post' })) as { items: unknown[] }).items).toHaveLength(1)
    await expect(read('documents.query', { from: 'post', perspective: 'draft' })).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(await read('documents.query', { from: 'form' })).toEqual({ items: [] })
    await expect(read('documents.create', { type: 'post', document: { title: 'x' } })).rejects.toMatchObject({
      code: 'forbidden',
    })

    const drafter = as(await host.authenticate(bearer((await make({ scope: 'draft' })).token)))
    await drafter('documents.create', { type: 'post', id: 'p2', document: { title: 'Two' } })
    await expect(drafter('documents.publish', { documents: [{ id: 'p2' }] })).rejects.toMatchObject({
      code: 'forbidden',
    })

    const writer = as(await host.authenticate(bearer((await make({ scope: 'write' })).token)))
    await expect(writer('documents.publish', { documents: [{ id: 'p2' }] })).resolves.toBeTruthy()
  })

  it('works over HTTP without the cookie rules, and the token never reaches the query string', async () => {
    const { host, make } = setup()
    const { token } = await make({ scope: 'draft' })
    const handler = createHandler(host)
    const response = await handler(
      new Request('https://cms.example.com/v1/op/documents.create', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ type: 'post', document: { title: 'From an agent' } }),
      }),
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as { document: { _updatedBy: string } }
    expect(body.document._updatedBy).toMatch(/^token:tok-/)
    const bad = await handler(
      new Request('https://cms.example.com/v1/op/documents.create', {
        method: 'POST',
        headers: { authorization: 'Bearer vat_tok-x_nope', 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(bad.status).toBe(401)
  })
})

describe('creating tokens', () => {
  it('never hands out more than the creator holds', async () => {
    const authorsOnly = definePlugin({
      name: 'roles',
      access: {
        permits: (actor, permission) => actor.id !== 'anonymous' && permission !== 'documents.publish',
      },
    })
    const host = createHost(
      { schema, store: memoryStore(), plugins: [tokenAuth(), authorsOnly] },
      { mode: 'hosted' },
    )
    const create = (input: Record<string, unknown>) =>
      host.core.call('authToken.create', { name: 'x', ...input }, { actor: owner })
    await expect(create({ scope: 'write' })).rejects.toMatchObject({ code: 'forbidden', path: ['scope'] })
    await expect(create({ scope: 'draft' })).resolves.toMatchObject({ info: { scope: 'draft' } })
  })
})

describe('the roles of whoever made it', () => {
  it('are kept on the token and put in its claims', async () => {
    const naming = definePlugin({ name: 'roles', access: { roles: () => ['editor', 'author'] } })
    const host = createHost(
      { schema, store: memoryStore(), plugins: [tokenAuth(), naming] },
      { mode: 'hosted' },
    )
    const made = (await host.core.call('authToken.create', { name: 'x' }, { actor: owner })) as {
      token: string
      info: unknown
    }
    expect(made.info).toMatchObject({ roles: ['editor', 'author'] })
    const actor = await host.authenticate(
      new Request('https://cms.example.com/', { headers: { authorization: `Bearer ${made.token}` } }),
    )
    expect(actor.claims).toMatchObject({ scope: 'draft', roles: ['editor', 'author'] })
  })
})

describe('type limits', () => {
  it('carry over to a preview token made from a typed token', async () => {
    const host = createHost(
      {
        schema,
        store: memoryStore({ capabilities: { drafts: true } }),
        plugins: [tokenAuth()],
        publicRead: false,
        preview: { secret: 'x'.repeat(40), urls: { post: () => '/p' } },
      },
      { mode: 'hosted' },
    )
    const as = (actor: Actor) => (name: string, input: unknown) => host.core.call(name, input, { actor })
    await as(owner)('documents.create', { type: 'post', id: 'p1', document: { title: 'Hi' } })
    await as(owner)('documents.create', { type: 'form', id: 'f1', document: { email: 'secret@example.com' } })
    await as(owner)('documents.publish', { documents: [{ id: 'p1' }, { id: 'f1' }] })
    const { token } = (await as(owner)('authToken.create', { name: 't', types: ['post'] })) as {
      token: string
    }
    const bearer = (value: string) =>
      new Request('https://cms.example.com/', { headers: { authorization: `Bearer ${value}` } })
    const agent = await host.authenticate(bearer(token))
    const link = (await as(agent)('documents.preview', { id: 'p1' })) as { token: string }
    const preview = await host.authenticate(bearer(link.token))
    const read = await as(preview)('documents.get', { id: 'f1' }).catch((error: unknown) => error)
    expect(JSON.stringify(read)).not.toContain('secret@example.com')
  })
})

describe('static tokens', () => {
  it('accepts tokens from the config without a schema half', async () => {
    const token = newToken('ci')
    const host = createHost(
      {
        schema: defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string() } })] }),
        store: memoryStore(),
        plugins: [
          tokenAuth({
            stored: false,
            tokens: [{ id: 'ci', name: 'CI', hash: await hashToken(token), scope: 'read' }],
          }),
        ],
      },
      { mode: 'hosted' },
    )
    const actor = await host.authenticate(
      new Request('https://cms.example.com/', { headers: { authorization: `Bearer ${token}` } }),
    )
    expect(actor).toMatchObject({ id: 'token:ci', name: 'CI', claims: { scope: 'read' } })
    expect(await host.resolveActors(['token:ci'])).toEqual([{ id: 'token:ci', name: 'CI' }])
    expect(host.core.operationsFor(actor).map((op) => op.name)).not.toContain('authToken.create')
  })

  it('checks the config entries', () => {
    expect(() =>
      tokenAuth({ tokens: [{ id: 'Bad_id', name: 'x', hash: 'sha256:0', scope: 'read' }] }),
    ).toThrow(/id/)
    expect(() => tokenAuth({ tokens: [{ id: 'ci', name: 'x', hash: 'plain', scope: 'read' }] })).toThrow(
      /hash/,
    )
    expect(() =>
      tokenAuth({
        tokens: [{ id: 'ci', name: 'x', hash: `sha256:${'0'.repeat(64)}`, scope: 'admin' as 'read' }],
      }),
    ).toThrow(/scope/)
  })

  it('asks for the schema half when tokens are stored', () => {
    expect(() =>
      createHost(
        {
          schema: defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string() } })] }),
          store: memoryStore(),
          plugins: [tokenAuth()],
        },
        { mode: 'hosted' },
      ),
    ).toThrow(/@vandracms\/auth-token\/schema/)
  })
})

describe('without drafts', () => {
  it('stores and authenticates tokens on a store with no drafts', async () => {
    const { host, bearer, make } = setup({}, false)
    const { token } = await make({ scope: 'write' })
    await expect(host.authenticate(bearer(token))).resolves.toMatchObject({ claims: { scope: 'write' } })
  })
})
