import { describe, expect, it } from 'vitest'
import { retainHistory } from '../src/index.js'

const at = (iso: string) => ({ time: iso })
const NOW = Date.parse('2026-12-15T12:00:00.000Z')

describe('retainHistory', () => {
  it('keeps the newest revisions whole', () => {
    const rows = Array.from({ length: 10 }, (_, n) => at(`2026-12-15T11:0${n}:00.000Z`))
    expect(retainHistory(rows, 100, 30, NOW)).toEqual(rows)
    expect(retainHistory(rows, 3, 30, NOW)).toEqual(rows.slice(-3))
  })

  it('keeps the last revision of each hour among the older ones, for a number of days', () => {
    const rows = [
      at('2026-11-01T09:00:00.000Z'), // older than 30 days: gone
      at('2026-12-14T09:10:00.000Z'),
      at('2026-12-14T09:50:00.000Z'), // the last of its hour: kept
      at('2026-12-14T10:05:00.000Z'), // the last of its hour: kept
      at('2026-12-15T11:00:00.000Z'), // the newest two: kept
      at('2026-12-15T11:01:00.000Z'),
    ]
    expect(retainHistory(rows, 2, 30, NOW)).toEqual(rows.slice(2))
  })
})
