import { createHost, defineSchema, defineType, f } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { proxyAuth } from './proxy-auth.js'

const secret = 'a-secret-of-at-least-thirty-two-characters'
const schema = defineSchema({ types: [defineType({ name: 'post', fields: { title: f.string() } })] })

function setup() {
  const plugin = proxyAuth({ secret, people: { 'ada@example.com': { name: 'Ada', roles: ['editor'] } } })
  return createHost({ schema, store: memoryStore(), plugins: [plugin] }, { mode: 'hosted' })
}

const request = (headers: Record<string, string>) =>
  new Request('https://cms.example.com/v1/op/documents.query', { headers })

describe('proxyAuth', () => {
  it('turns the proxy headers into an actor with roles', async () => {
    const actor = await setup().authenticate(
      request({ 'x-forwarded-email': 'Ada@example.com', 'x-proxy-secret': secret }),
    )
    expect(actor).toEqual({
      id: 'proxy:ada@example.com',
      kind: 'person',
      name: 'Ada',
      claims: { email: 'ada@example.com', roles: ['editor'] },
    })
  })

  it('passes a request without the header on, which a hosted server treats as anonymous', async () => {
    expect((await setup().authenticate(request({}))).id).toBe('anonymous')
  })

  it('refuses a wrong secret and a person not on the list', async () => {
    const host = setup()
    await expect(
      host.authenticate(request({ 'x-forwarded-email': 'ada@example.com', 'x-proxy-secret': 'wrong' })),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      host.authenticate(request({ 'x-forwarded-email': 'eve@example.com', 'x-proxy-secret': secret })),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('offers a login button whose route sends the person to the Studio', async () => {
    const host = setup()
    expect(host.info.logins).toEqual([
      { plugin: 'auth-proxy', label: 'Sign in with company SSO', start: '/auth/proxy' },
    ])
    const response = await host.route(new Request('https://cms.example.com/auth/proxy'))
    expect(response?.status).toBe(303)
    expect(response?.headers.get('location')).toBe('/studio/')
  })

  it('names people in history', async () => {
    expect(await setup().resolveActors(['proxy:ada@example.com', 'proxy:eve@example.com'])).toEqual([
      { id: 'proxy:ada@example.com', name: 'Ada' },
    ])
  })
})
