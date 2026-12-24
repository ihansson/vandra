/**
 * `serveStdio` speaks newline-delimited JSON-RPC on the streams it is given,
 * as an MCP client launching `vandra mcp` would see it.
 */
import { PassThrough } from 'node:stream'
import { createHost, defineSchema, defineType, f } from '@vandracms/core'
import { memoryStore } from '@vandracms/store-memory'
import { describe, expect, it } from 'vitest'
import { serveStdio } from '../src/index.js'

const schema = defineSchema({ types: [defineType({ name: 'page', fields: { title: f.string() } })] })

describe('serveStdio', () => {
  it('answers initialize, tools/list and tools/call over the streams', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const host = createHost({ schema, store: memoryStore() }, { mode: 'local' })
    await serveStdio(host, { stdin, stdout, root: process.cwd() })

    let buffer = ''
    const waiting = new Map<number, (message: any) => void>()
    stdout.on('data', (chunk) => {
      buffer += String(chunk)
      let end = buffer.indexOf('\n')
      while (end >= 0) {
        const message = JSON.parse(buffer.slice(0, end))
        buffer = buffer.slice(end + 1)
        waiting.get(message.id)?.(message)
        end = buffer.indexOf('\n')
      }
    })
    let next = 1
    const request = (method: string, params: unknown) =>
      new Promise<any>((resolve) => {
        const id = next++
        waiting.set(id, resolve)
        stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })

    const init = await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '1' },
    })
    expect(init.result.serverInfo.name).toBe('vandra')
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)

    const list = await request('tools/list', {})
    expect(list.result.tools.map((tool: { name: string }) => tool.name)).toContain('documents_create')

    const made = await request('tools/call', {
      name: 'documents_create',
      arguments: { type: 'page', id: 'home', document: { title: 'Home' } },
    })
    expect(JSON.parse(made.result.content[0].text).document._updatedBy).toBe('local:mcp')
    stdin.end()
  })

  it('refuses a hosted host without an actor', async () => {
    const host = createHost({ schema, store: memoryStore(), auth: 'none' }, { mode: 'hosted' })
    await expect(serveStdio(host, { stdin: new PassThrough(), stdout: new PassThrough() })).rejects.toThrow(
      'for local projects',
    )
  })
})
