/** Which routes the HTTP client uses, and how it reads failures. */
import { decodeQuery, encodeQuery, isVandraError } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { createClient, GET_QUERY_LIMIT } from '../src/index.js'
import { EDITOR_TOKEN, makeCore, type Schema, testServer } from './fixtures.js'

function setup(options: { token?: string; url?: string } = {}) {
  const core = makeCore()
  const server = testServer(core)
  const client = createClient<Schema>({
    url: options.url ?? 'http://cms.test',
    fetch: server.fetch,
    ...(options.token ? { token: options.token } : {}),
  })
  return { core, server, client }
}

describe('the HTTP client', () => {
  it('sends short published queries as GET with a canonical q, and others as POST', async () => {
    const { server, client } = setup({ token: EDITOR_TOKEN })
    await client.from('post').select({ title: true }).limit(2)
    await client.from('post').perspective('draft').select({ title: true })
    const long = 'x'.repeat(GET_QUERY_LIMIT)
    await client.from('post').where({ title: long })

    const [get, draft, big] = server.requests
    expect(get!.method).toBe('GET')
    expect(get!.path.startsWith('/v1/query?q=')).toBe(true)
    expect(decodeQuery(get!.path.slice('/v1/query?q='.length))).toEqual({
      from: 'post',
      select: { title: true },
      limit: 2,
    })
    expect(draft).toMatchObject({ method: 'POST', path: '/v1/query', body: { perspective: 'draft' } })
    expect(big).toMatchObject({ method: 'POST', path: '/v1/query' })
  })

  it('gives identical queries the same q whatever the key order', () => {
    const a = encodeQuery({ from: 'post', limit: 1, where: { title: 'Grüße', slug: 'a' } })
    const b = encodeQuery({ where: { slug: 'a', title: 'Grüße' }, limit: 1, from: 'post' })
    expect(a).toBe(b)
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeQuery(a)).toEqual({ from: 'post', limit: 1, where: { slug: 'a', title: 'Grüße' } })
    expect(() => decodeQuery('not json!')).toThrow(/base64url/)
  })

  it('uses GET /v1/documents/:id for published reads and POST /v1/op/<name> for the rest', async () => {
    const { server, client } = setup({ token: EDITOR_TOKEN, url: 'http://cms.test/cms/' })
    await client.documents.create({ type: 'person', id: 'ada', document: { name: 'Ada' } })
    await client.documents.get({ id: 'ada' })
    await client.documents.get({ id: 'ada', perspective: 'draft' })
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /cms/v1/op/documents.create',
      'GET /cms/v1/documents/ada',
      'POST /cms/v1/op/documents.get',
    ])
  })

  it('sends the token, JSON content type and accept header', async () => {
    const { server, client } = setup({ token: EDITOR_TOKEN })
    await client.schema.get()
    const [request] = server.requests
    expect(request!.headers.get('authorization')).toBe(`Bearer ${EDITOR_TOKEN}`)
    expect(request!.headers.get('content-type')).toBe('application/json')
    expect(request!.headers.get('accept')).toBe('application/json')
  })

  it('asks a token function before every request, and sends no header without a token', async () => {
    const core = makeCore()
    const server = testServer(core)
    let calls = 0
    const client = createClient<Schema>({
      url: 'http://cms.test',
      fetch: server.fetch,
      headers: () => ({ 'X-Trace': String(calls) }),
      token: () => (++calls > 1 ? EDITOR_TOKEN : undefined),
    })
    await client.system.info()
    await client.system.info()
    expect(server.requests[0]!.headers.get('authorization')).toBeNull()
    expect(server.requests[1]!.headers.get('authorization')).toBe(`Bearer ${EDITOR_TOKEN}`)
    expect(server.requests[1]!.headers.get('x-trace')).toBe('1')
  })

  it('turns the error body into a VandraError with the status in details', async () => {
    const { client } = setup()
    const error = await client.documents.create({ type: 'person', document: { name: 'x' } }).catch((e) => e)
    expect(isVandraError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'unauthenticated', details: { status: 401 } })
  })

  it('falls back to the status when the body is not an error', async () => {
    const client = createClient<Schema>({
      url: 'http://cms.test',
      fetch: (async () =>
        new Response('<html>gone</html>', { status: 404, statusText: 'Not Found' })) as typeof fetch,
    })
    await expect(client.from('post')).rejects.toMatchObject({
      code: 'not_found',
      message: 'GET /v1/query answered 404 Not Found.',
      details: { status: 404 },
    })
  })
})
