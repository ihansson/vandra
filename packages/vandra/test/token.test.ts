import path from 'node:path'
import { tokenAuth } from '@vandracms/auth-token'
import { tokenSchema } from '@vandracms/auth-token/schema'
import { createHost, defineConfig, defineSchema, defineType, f } from '@vandracms/core'
import { fsStore } from '@vandracms/store-fs'
import { afterAll, describe, expect, it } from 'vitest'
import { main } from '../src/cli/index.js'
import { captureIo, cleanupAll, fsProject } from './helpers.js'

afterAll(cleanupAll)

async function project(withTokens = true) {
  const base = await fsProject()
  const config = () =>
    defineConfig({
      schema: defineSchema({
        types: [defineType({ name: 'post', fields: { title: f.string().required() } })],
        plugins: withTokens ? [tokenSchema()] : [],
      }),
      store: fsStore({ dir: path.join(base.dir, 'content'), watch: false }),
      plugins: withTokens ? [tokenAuth()] : [],
    })
  const run = async (...argv: string[]) => {
    const io = captureIo()
    const code = await main(argv, { io, cwd: base.dir, importModule: async () => ({ default: config() }) })
    return { code, io }
  }
  return { dir: base.dir, config, run }
}

describe('vandra token', () => {
  it('creates a token that works, lists it and revokes it', async () => {
    const { config, run } = await project()
    const created = await run(
      'token',
      'create',
      '--name',
      'Build server',
      '--scope',
      'read',
      '--expires',
      '30',
    )
    expect(created.code).toBe(0)
    // The token is alone on stdout. What it is goes to stderr.
    expect(created.io.stdout).toHaveLength(1)
    const secret = created.io.stdout[0]!
    expect(created.io.stderr.join('\n')).toMatch(
      /Created the token "Build server" \([a-z0-9-]+\): scope read, expires \d{4}-\d\d-\d\d\./,
    )
    expect(created.io.stderr.join('\n')).not.toContain(secret)

    const asToken = async () => {
      const host = createHost(config(), { mode: 'hosted' })
      try {
        return await host.authenticate(
          new Request('https://cms.example.com/v1/op/system.info', {
            headers: { authorization: `Bearer ${secret}` },
          }),
        )
      } finally {
        await host.close()
      }
    }
    const actor = await asToken()
    expect(actor).toMatchObject({ name: 'Build server' })
    const id = actor.id.slice('token:'.length)

    const listed = await run('token', 'list')
    expect(listed.io.text).toContain('1 API token:')
    expect(listed.io.text).toContain(`${id}  Build server: read, expires`)
    expect(listed.io.text).not.toContain(secret)
    const json = await run('token', 'list', '--json')
    expect(JSON.parse(json.io.stdout.join('\n'))).toMatchObject([
      { id, name: 'Build server', scope: 'read', createdBy: 'local:ada-lovelace' },
    ])

    const revoked = await run('token', 'revoke', id)
    expect(revoked.code).toBe(0)
    expect(revoked.io.text).toContain(`Revoked the token "Build server" (${id}).`)
    await expect(asToken()).rejects.toMatchObject({ code: 'unauthenticated' })
    expect((await run('token', 'list')).io.text).toContain('revoked')
    expect((await run('token', 'revoke', 'nothing-here')).code).toBe(1)
  })

  it('limits a token to document types, and refuses one the schema does not have', async () => {
    const { run } = await project()
    const created = await run('token', 'create', '--name', 'Posts', '--types', 'post', '--json')
    expect(JSON.parse(created.io.stdout.join('\n'))).toMatchObject({
      token: expect.any(String),
      info: { name: 'Posts', scope: 'draft', types: ['post'] },
    })
    const wrong = await run('token', 'create', '--name', 'Pages', '--types', 'page')
    expect(wrong.code).toBe(1)
    expect(wrong.io.text).toContain('"page" is not a document type')
  })

  it('explains its usage', async () => {
    const { run } = await project()
    for (const argv of [
      ['token'],
      ['token', 'make'],
      ['token', 'create'],
      ['token', 'create', '--name', 'x', '--scope', 'admin'],
      ['token', 'create', '--name', 'x', '--expires', 'soon'],
      ['token', 'list', '--name', 'x'],
      ['token', 'revoke'],
      ['token', 'list', 'extra'],
    ])
      expect((await run(...argv)).code, argv.join(' ')).toBe(2)
  })

  it('says what to add when the project keeps no tokens', async () => {
    const { run } = await project(false)
    const listed = await run('token', 'list')
    expect(listed.code).toBe(2)
    expect(listed.io.text).toContain('tokenAuth()')
  })
})
