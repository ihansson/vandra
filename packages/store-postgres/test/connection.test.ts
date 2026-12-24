/**
 * What happens when Postgres drops a connection, as a restart or a failover
 * does. PGlite has no connections to drop, so this runs `pg` against a small
 * server that speaks just enough of the protocol.
 */
import { type AddressInfo, createServer, type Socket } from 'node:net'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { type PgPool, poolDriver, postgresStore } from '../src/index.js'

const sockets = new Set<Socket>()
const message = (type: string, body = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5)
  head.write(type, 0)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}
const ready = message('Z', Buffer.from('I'))
/** Accepts anyone, and answers every query with no rows. */
const server = createServer((socket) => {
  let started = false
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  socket.on('error', () => {})
  socket.on('data', () => {
    const answer = started ? message('C', Buffer.from('SELECT 0\0')) : message('R', Buffer.alloc(4))
    started = true
    socket.write(Buffer.concat([answer, ready]))
  })
})
let url: string

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `postgres://u@127.0.0.1:${(server.address() as AddressInfo).port}/d?sslmode=disable`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))

const settle = () => new Promise((resolve) => setTimeout(resolve, 100))
const dropAll = async () => {
  for (const socket of sockets) socket.destroy()
  await settle()
}

// An `error` event nobody listens for is an uncaught exception, which fails the run.
it('goes on after an idle connection is dropped', async () => {
  const store = postgresStore({ url })
  await store.ready()
  expect(sockets.size).toBe(1)
  await dropAll()
  expect(sockets.size).toBe(0)
  expect(await store.version!()).toBe('0')
  await store.close()
})

it('fails the transaction whose connection is dropped, and nothing else', async () => {
  const pool = new pg.Pool({ connectionString: url })
  pool.on('error', () => {})
  const driver = poolDriver(pool as unknown as PgPool)
  await expect(
    driver.transaction(async (tx) => {
      await dropAll()
      await tx.all('SELECT 1', [])
    }),
  ).rejects.toThrow()
  expect(pool.totalCount).toBe(0)
  expect(await driver.all('SELECT 1', [])).toEqual([])
  await driver.close()
})
