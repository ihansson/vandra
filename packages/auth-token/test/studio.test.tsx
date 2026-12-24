import { type Actor, createHost, defineSchema, defineType, f } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { defineStudio, type ToolProps } from '@vandracms/studio'
import { ThemeProvider } from '@vandracms/ui'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { tokenAuth } from '../src/index.js'
import { tokenSchema } from '../src/schema.js'
import {
  CreatedToken,
  createToken,
  describeState,
  listTokens,
  resolveNames,
  revokeToken,
  type TokenInfo,
  type TokensToolProps,
  TokenTable,
  tokenState,
  tokenStudio,
} from '../src/studio/index.js'
import { problemOf } from '../src/studio/tokens.js'

const ada: Actor = { id: 'github:1', kind: 'person', name: 'Ada', claims: {} }

function setup(withTokens = true) {
  const schema = defineSchema({
    types: [defineType({ name: 'post', fields: { title: f.string() } })],
    plugins: withTokens ? [tokenSchema()] : [],
  })
  const host = createHost(
    { schema, store: memoryStore(), plugins: withTokens ? [tokenAuth()] : [] },
    { mode: 'local' },
  )
  // What the Studio's `api.call` does, without HTTP in between.
  const api = { call: (name: string, input?: unknown) => host.core.call(name, input ?? {}, { actor: ada }) }
  return { host, api }
}

const render = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(ThemeProvider, null, node))

describe('the token screen', () => {
  it('is a Studio plugin with one tool, whose props the Studio fills', () => {
    const plugin = tokenStudio()
    expect(plugin.tools).toMatchObject({ tokens: { title: 'auth-token.title' } })
    expect(plugin.strings.en?.['auth-token.title']).toBe('API tokens')
    expect(() => defineStudio({ plugins: [plugin] })).not.toThrow()
    expectTypeOf<ToolProps>().toMatchTypeOf<TokensToolProps>()
  })

  it('creates, lists and revokes through the plugin operations', async () => {
    const { api, host } = setup()
    expect(await listTokens(api)).toEqual([])
    const made = await createToken(api, {
      name: '  Build server ',
      scope: 'read',
      types: ['post'],
      expiresInDays: 30,
    })
    expect(made.token).toMatch(/^vat_/)
    expect(made.info).toMatchObject({
      name: 'Build server',
      scope: 'read',
      types: ['post'],
      createdBy: 'github:1',
    })
    const second = await createToken(api, { name: 'Agent', scope: 'draft', types: [] })
    expect(second.info.types).toBeUndefined()

    await revokeToken(api, made.info.id)
    const listed = await listTokens(api)
    // Working tokens come first.
    expect(listed.map((token) => token.name)).toEqual(['Agent', 'Build server'])
    expect(tokenState(listed[1]!, Date.now())).toBe('revoked')
    expect(JSON.stringify(listed)).not.toContain(made.token)
    await host.close()
  })

  it('says what is missing when the server keeps no tokens', async () => {
    const { api, host } = setup(false)
    const problem = await listTokens(api).then(
      () => '',
      (error) => problemOf(error),
    )
    expect(problem).toContain('tokenAuth()')
    await host.close()
  })

  it('words each state', () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z')
    const base: TokenInfo = { id: 'a', name: 'A', scope: 'read' }
    expect(describeState(base, now)).toBe('No expiry')
    expect(describeState({ ...base, expiresAt: '2027-01-14T12:00:00.000Z' }, now)).toBe('Expires 2027-01-14')
    expect(describeState({ ...base, expiresAt: '2026-12-01T12:00:00.000Z' }, now)).toBe('Expired 2026-12-01')
    expect(
      describeState(
        { ...base, expiresAt: '2027-01-14T12:00:00.000Z', revokedAt: '2026-12-10T08:00:00.000Z' },
        now,
      ),
    ).toBe('Revoked 2026-12-10')
  })

  it('draws the table, with a revoke button only on tokens that still work', () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z')
    const html = render(
      createElement(TokenTable, {
        now,
        onRevoke() {},
        names: new Map([['github:1', 'Ian Hansson']]),
        tokens: [
          {
            id: 'build',
            name: 'Build server',
            scope: 'read',
            types: ['post'],
            createdAt: '2026-12-01T09:00:00.000Z',
            createdBy: 'github:1',
          },
          { id: 'old', name: 'Old agent', scope: 'write', revokedAt: '2026-12-10T08:00:00.000Z' },
        ],
      }),
    )
    expect(html).toContain('Build server')
    expect(html).toContain('post only')
    expect(html).toContain('every type')
    expect(html).toContain('Revoked Dec 10, 2026')
    expect(html).toContain('Dec 1, 2026 by Ian Hansson')
    expect(html).toContain('>Read<')
    expect(html.match(/<button/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Revoke Build server"')
  })

  it('names the people who made tokens, and keeps the id when nobody can', async () => {
    const api = {
      call: async (_name: string, input?: unknown) => ({
        actors: (input as { ids: string[] }).ids
          .filter((id) => id === 'local:ian')
          .map((id) => ({ id, name: 'Ian' })),
      }),
    }
    expect(await resolveNames(api, ['local:ian', 'github:9', 'local:ian'])).toEqual(
      new Map([['local:ian', 'Ian']]),
    )
    const failing = { call: async () => Promise.reject(new Error('not_found')) }
    expect(await resolveNames(failing, ['local:ian'])).toEqual(new Map())
  })

  it('shows a new token once, and says so', () => {
    const html = render(createElement(CreatedToken, { token: 'vat_build_secret', name: 'Build server' }))
    expect(html).toContain('vat_build_secret')
    expect(html).toContain('it is not shown again')
  })
})
