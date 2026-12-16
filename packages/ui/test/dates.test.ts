import { describe, expect, it } from 'vitest'
import { addTo, firstDayOfWeek, formatDate, formatTime, parseDate, parseTime } from '../src/dates.js'

const ymd = (year: number, month: number, day: number) => ({ year, month, day })

describe('parseDate', () => {
  it('reads ISO in any locale', () => {
    expect(parseDate('2027-01-15', 'en-US')).toEqual(ymd(2027, 1, 15))
    expect(parseDate('2027-01-15', 'de')).toEqual(ymd(2027, 1, 15))
  })
  it('reads numbers in the locale order', () => {
    expect(parseDate('12/16/2026', 'en-US')).toEqual(ymd(2026, 12, 16))
    expect(parseDate('16/12/2026', 'en-GB')).toEqual(ymd(2026, 12, 16))
    expect(parseDate('16.12.26', 'de')).toEqual(ymd(2026, 12, 16))
  })
  it('reads month names, short or long, in either order', () => {
    expect(parseDate('Dec 16, 2026', 'en-US')).toEqual(ymd(2026, 12, 16))
    expect(parseDate('16 december 2026', 'en-GB')).toEqual(ymd(2026, 12, 16))
    expect(parseDate('16. Dez. 2026', 'de')).toEqual(ymd(2026, 12, 16))
    expect(parseDate('2026 sept 3', 'en')).toEqual(ymd(2026, 9, 3))
  })
  it('refuses what is not a date', () => {
    for (const text of ['', 'soon', '2026-02-30', '13/13/2026', '12/2026', 'Dec 2026', '1/2/3/4'])
      expect(parseDate(text, 'en-US'), text).toBeNull()
  })
  it('reads back what it writes', () => {
    for (const locale of ['en', 'en-GB', 'de', 'fr', 'sv', 'ja'])
      expect(parseDate(formatDate(ymd(2026, 3, 9), locale), locale), locale).toEqual(ymd(2026, 3, 9))
  })
})

describe('parseTime', () => {
  it('reads 24 and 12 hour clocks', () => {
    expect(parseTime('14:30', 'en')).toEqual({ hour: 14, minute: 30 })
    expect(parseTime('2:30 pm', 'en')).toEqual({ hour: 14, minute: 30 })
    expect(parseTime('12 am', 'en')).toEqual({ hour: 0, minute: 0 })
    expect(parseTime('2pm', 'en')).toEqual({ hour: 14, minute: 0 })
    expect(parseTime('1430', 'en')).toEqual({ hour: 14, minute: 30 })
    expect(parseTime('9.05', 'de')).toEqual({ hour: 9, minute: 5 })
  })
  it('refuses what is not a time', () => {
    for (const text of ['25:00', '10:75', '13 pm', 'noon']) expect(parseTime(text, 'en'), text).toBeNull()
  })
  it('reads back what it writes', () => {
    for (const locale of ['en', 'en-GB', 'de', 'ko'])
      expect(parseTime(formatTime({ hour: 15, minute: 5 }, locale), locale), locale).toEqual({
        hour: 15,
        minute: 5,
      })
  })
})

describe('calendar arithmetic', () => {
  it('keeps the day inside a shorter month', () => {
    expect(addTo(ymd(2026, 1, 31), { months: 1 })).toEqual(ymd(2026, 2, 28))
    expect(addTo(ymd(2026, 12, 31), { days: 1 })).toEqual(ymd(2027, 1, 1))
    expect(addTo(ymd(2024, 2, 29), { years: 1 })).toEqual(ymd(2025, 2, 28))
  })
  it('knows where the week starts', () => {
    expect(firstDayOfWeek('en-US')).toBe(0)
    expect(firstDayOfWeek('en-GB')).toBe(1)
    expect(firstDayOfWeek('de')).toBe(1)
  })
})
