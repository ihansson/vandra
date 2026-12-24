import type { DocumentStore } from '@vandracms/core'
import { describe, expect, it } from 'vitest'
import { conformanceFile } from './conformance-file.js'
import { kvStore, memoryKv } from './kv-store.js'

const pkg = { name: 'vandra-store-kv', version: '1.0.0' }
const now = () => new Date('2026-12-15T10:00:00Z')

describe('conformance.json', () => {
  it('reports a passing store with its capabilities and counts', async () => {
    const file = await conformanceFile({
      pkg,
      kit: '0.1.0',
      stores: [() => kvStore({ kv: memoryKv() })],
      now,
    })
    expect(file).toMatchObject({ format: 1, package: 'vandra-store-kv', version: '1.0.0', kit: '0.1.0' })
    expect(file.generatedAt).toBe('2026-12-15T10:00:00.000Z')
    const [report] = file.reports
    expect(report).toMatchObject({ kind: 'store', name: 'kv', passed: true, apiVersion: 1, failures: [] })
    expect(report!.capabilities).toMatchObject({ drafts: true, transactions: false })
    expect(report!.counts.pass).toBeGreaterThan(10)
    expect(report!.counts.fail).toBe(0)
  })

  it('reports the checks a broken store fails', async () => {
    const broken = (): DocumentStore => {
      const store = kvStore({ kv: memoryKv() })
      return { ...store, get: async (ids) => ids.map(() => null) }
    }
    const file = await conformanceFile({ pkg, kit: '0.1.0', stores: [broken], now })
    expect(file.reports[0]!.passed).toBe(false)
    expect(file.reports[0]!.failures.length).toBeGreaterThan(0)
  })
})
