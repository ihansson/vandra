import { describe, expect, it } from 'vitest'
import { sessionCookie } from '../../src/index.js'

const secret = 'a'.repeat(32)
const other = 'b'.repeat(32)

/** A request carrying the cookie a `Set-Cookie` value sets. */
const carrying = (...setCookies: string[]) =>
  new Request('https://cms.example/v1/op/system.info', {
    headers: { cookie: setCookies.map((value) => value.split(';')[0]).join('; ') },
  })

describe('sessionCookie', () => {
  it('issues a cookie with the attributes the spec asks for and reads it back', async () => {
    const sessions = sessionCookie<{ id: string }>({ secret, now: () => Date.parse('2026-06-01T00:00:00Z') })
    const header = await sessions.issue({ id: 'github:1' })
    expect(sessions.name).toBe('__Host-vandra_session')
    expect(header).toMatch(
      /^__Host-vandra_session=[\w-]+\.[\w-]+; Max-Age=1209600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    )
    expect(await sessions.read(carrying(header))).toEqual({
      data: { id: 'github:1' },
      issuedAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-06-15T00:00:00.000Z',
    })
  })

  it('answers null, and never throws, for a missing, altered, foreign or expired cookie', async () => {
    let time = Date.parse('2026-06-01T00:00:00Z')
    const sessions = sessionCookie<{ id: string }>({ secret, maxAge: 60, now: () => time })
    const header = await sessions.issue({ id: 'github:1' })
    const value = header.split(';')[0]!.split('=')[1]!
    const [payload, signature] = value.split('.') as [string, string]
    const forged = btoa(JSON.stringify({ d: { id: 'github:2' }, i: 0, e: 9_999_999_999 })).replace(/=+$/, '')

    expect(await sessions.read(new Request('https://cms.example/'))).toBeNull()
    expect(await sessions.read(carrying(`${sessions.name}=${forged}.${signature}`))).toBeNull()
    expect(await sessions.read(carrying(`${sessions.name}=${payload}.AAAA`))).toBeNull()
    expect(await sessions.read(carrying(`${sessions.name}=${payload}`))).toBeNull()
    expect(await sessions.read(carrying(`${sessions.name}=%%%.%%%`))).toBeNull()
    const elsewhere = sessionCookie({ secret: other, now: () => time })
    expect(await elsewhere.read(carrying(header))).toBeNull()

    time += 59_000
    expect(await sessions.read(carrying(header))).not.toBeNull()
    time += 1_000
    expect(await sessions.read(carrying(header))).toBeNull()
  })

  it('does not accept one cookie as another', async () => {
    const login = sessionCookie({ secret, name: 'login' })
    const state = sessionCookie({ secret, name: 'oauth_state', maxAge: 600 })
    const value = (await state.issue({ next: '/' })).split(';')[0]!.split('=')[1]!
    expect(await login.read(carrying(`login=${value}`))).toBeNull()
    expect(await state.read(carrying(`oauth_state=${value}`))).toMatchObject({ data: { next: '/' } })
  })

  it('rotates secrets: the first signs and every one is accepted', async () => {
    const before = sessionCookie({ secret: other })
    const after = sessionCookie({ secret: [secret, other] })
    expect(await after.read(carrying(await before.issue({ id: 1 })))).toMatchObject({ data: { id: 1 } })
    expect(await before.read(carrying(await after.issue({ id: 1 })))).toBeNull()
  })

  it('picks the valid cookie when a request carries the name twice', async () => {
    const sessions = sessionCookie({ secret })
    const good = await sessions.issue({ id: 1 })
    expect(await sessions.read(carrying(`${sessions.name}=junk.junk`, good))).toMatchObject({
      data: { id: 1 },
    })
  })

  it('clears the cookie with the same attributes', () => {
    expect(sessionCookie({ secret }).clear()).toBe(
      '__Host-vandra_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
    )
  })

  it('drops Secure and the __Host- prefix only when told to', async () => {
    const sessions = sessionCookie({ secret, secure: false })
    expect(sessions.name).toBe('vandra_session')
    expect(await sessions.issue({})).not.toContain('Secure')
    expect(sessionCookie({ secret, path: '/cms' }).name).toBe('vandra_session')
  })

  it('refuses a weak setup with an error that says what to do', async () => {
    expect(() => sessionCookie({ secret: 'short' })).toThrow(/at least 32 characters/)
    expect(() => sessionCookie({ secret: [] })).toThrow(/required/)
    expect(() => sessionCookie({ secret, name: 'bad name' })).toThrow(/cookie name/)
    expect(() => sessionCookie({ secret, name: '__Host-x', secure: false })).toThrow(/Secure/)
    expect(() => sessionCookie({ secret, maxAge: 0 })).toThrow(/maxAge/)
    const sessions = sessionCookie({ secret })
    await expect(sessions.issue({ big: 'x'.repeat(5000) })).rejects.toThrow(/too large/)
    await expect(sessions.issue(undefined)).rejects.toThrow(/JSON/)
  })
})
