/**
 * Reading and writing dates and times as a person types them, for
 * `DateInput`. Pure functions of the text and the locale, so they are
 * tested without a browser.
 *
 * A date is read in the locale's order of day, month and year, with the
 * month as a number or a name ("16 Dec 2026", "12/16/2026" in `en-US`),
 * or as ISO 8601 (`2026-12-16`) in any locale. A two-digit year is in this
 * century. A time is hours and minutes, on a 24-hour or a 12-hour clock
 * ("14:30", "2:30 pm", "2pm", "1430").
 */

export interface CalendarDate {
  year: number
  /** 1 to 12. */
  month: number
  day: number
}

export interface ClockTime {
  hour: number
  minute: number
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

export const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate()

export const isoDate = (date: CalendarDate) => `${pad(date.year, 4)}-${pad(date.month)}-${pad(date.day)}`
export const isoTime = (time: ClockTime) => `${pad(time.hour)}:${pad(time.minute)}`

/** `2026-12-16`, or the date part of `2026-12-16T09:00`. */
export function readIsoDate(value: string | undefined): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  if (!match) return null
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
  return valid(date) ? date : null
}

/** The time part of `2026-12-16T09:00`. */
export function readIsoTime(value: string | undefined): ClockTime | null {
  const match = /T(\d{2}):(\d{2})/.exec(value ?? '')
  if (!match) return null
  const time = { hour: Number(match[1]), minute: Number(match[2]) }
  return time.hour < 24 && time.minute < 60 ? time : null
}

const valid = (d: CalendarDate) =>
  d.year >= 1 &&
  d.year <= 9999 &&
  d.month >= 1 &&
  d.month <= 12 &&
  d.day >= 1 &&
  d.day <= daysInMonth(d.year, d.month)

const toUtc = (d: CalendarDate) => {
  const at = new Date(Date.UTC(2000, d.month - 1, d.day))
  at.setUTCFullYear(d.year)
  return at
}

/** The date as a person reads it in the locale, such as "Dec 16, 2026". Read back by `parseDate`. */
export function formatDate(date: CalendarDate, locale: string, style: 'medium' | 'full' = 'medium'): string {
  const options: Intl.DateTimeFormatOptions =
    style === 'full'
      ? { dateStyle: 'full', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
  return new Intl.DateTimeFormat(locale, options).format(toUtc(date))
}

/** The time as the locale writes it, such as "2:30 PM" or "14:30". Read back by `parseTime`. */
export function formatTime(time: ClockTime, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, 0, 1, time.hour, time.minute)),
  )
}

/** The month and year a calendar shows, such as "December 2026". */
export function formatMonth(year: number, month: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    toUtc({ year, month, day: 1 }),
  )
}

/** Weekday names from the first day of the week, short and long. */
export function weekdays(locale: string, firstDay: number): Array<{ short: string; long: string }> {
  const short = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' })
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  // 4 January 1970 was a Sunday (day 0).
  return Array.from({ length: 7 }, (_, i) => {
    const at = new Date(Date.UTC(1970, 0, 4 + ((firstDay + i) % 7)))
    return { short: short.format(at), long: long.format(at) }
  })
}

/** The first day of the week in the locale: 0 Sunday to 6 Saturday. */
export function firstDayOfWeek(locale: string): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number }
      weekInfo?: { firstDay: number }
    }
    const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay
    if (typeof first === 'number') return first % 7
  } catch {
    // An unknown tag: fall through.
  }
  return /^en-(US|CA)|^(ja|ko|zh-TW|he|pt-BR)/i.test(locale) || locale === 'en' ? 0 : 1
}

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // The dot of an abbreviation ("dez."), not the one between numbers.
    .replace(/(\p{L})\./gu, '$1')

const monthCache = new Map<string, string[][]>()
function monthNames(locale: string): string[][] {
  let names = monthCache.get(locale)
  if (!names) {
    const forms = (['long', 'short'] as const).map(
      (month) => new Intl.DateTimeFormat(locale, { month, timeZone: 'UTC' }),
    )
    names = Array.from({ length: 12 }, (_, i) =>
      forms.map((form) => fold(form.format(new Date(Date.UTC(2000, i, 1))))),
    )
    monthCache.set(locale, names)
  }
  return names
}

/** The order the locale writes a numeric date in, such as `['m', 'd', 'y']` for `en-US`. */
export function numericOrder(locale: string): Array<'d' | 'm' | 'y'> {
  const parts = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(2026, 11, 16)))
  const order = parts.flatMap((part) =>
    part.type === 'day'
      ? ['d' as const]
      : part.type === 'month'
        ? ['m' as const]
        : part.type === 'year'
          ? ['y' as const]
          : [],
  )
  return order.length === 3 ? order : ['y', 'm', 'd']
}

const fullYear = (text: string) => {
  const n = Number(text)
  return text.length <= 2 ? 2000 + n : n
}

/** A date from what a person typed, or `null` when it is not one. */
export function parseDate(text: string, locale: string): CalendarDate | null {
  const folded = fold(text.trim())
  if (!folded) return null
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(folded)
  if (iso) {
    const date = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) }
    return valid(date) ? date : null
  }
  // Digits and letters apart, so "2026年3月9日" reads as 2026, 3 and 9.
  const tokens = folded
    .replace(/(\p{N})(?=\p{L})|(\p{L})(?=\p{N})/gu, '$1$2 ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const numbers: string[] = []
  let named: number | undefined
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      numbers.push(token)
      continue
    }
    // A month name, or the start of one: "dec", "december", "sept".
    const index =
      token.length >= 3
        ? monthNames(locale).findIndex((forms) =>
            forms.some((name) => name.startsWith(token) || (token.startsWith(name) && name.length >= 3)),
          )
        : -1
    // A one-letter unit, such as 年 (year) or 日 (day), says nothing the order does not.
    if (index < 0 && [...token].length === 1 && /\p{Script=Han}|\p{Script=Hangul}/u.test(token)) continue
    if (index < 0 || named !== undefined) return null
    named = index + 1
  }
  let date: CalendarDate
  if (named !== undefined) {
    if (numbers.length !== 2) return null
    const [a = '', b = ''] = numbers
    const yearFirst =
      a.length >= 3 ||
      (b.length <= 2 && numericOrder(locale).indexOf('y') < numericOrder(locale).indexOf('d'))
    date = yearFirst
      ? { year: fullYear(a), month: named, day: Number(b) }
      : { year: fullYear(b), month: named, day: Number(a) }
  } else {
    if (numbers.length !== 3) return null
    const order: Array<'d' | 'm' | 'y'> =
      (numbers[0] ?? '').length >= 3 ? ['y', 'm', 'd'] : numericOrder(locale)
    const at = (part: 'd' | 'm' | 'y') => numbers[order.indexOf(part)] ?? ''
    if (at('y').length === 3 || at('y').length > 4) return null
    date = { year: fullYear(at('y')), month: Number(at('m')), day: Number(at('d')) }
  }
  return valid(date) ? date : null
}

/** A time from what a person typed, or `null` when it is not one. */
export function parseTime(text: string, locale: string): ClockTime | null {
  const folded = fold(text.trim()).replace(/\s+/g, ' ')
  if (!folded) return null
  const periods = dayPeriods(locale)
  let period: 'am' | 'pm' | undefined
  let rest = folded
  for (const [name, which] of periods) {
    if (name && rest.includes(name)) {
      period = which
      rest = rest.replace(name, ' ')
      break
    }
  }
  const match = /^\s*(\d{1,2})(?:\s*[:.h]\s*(\d{2})|(\d{2}))?\s*$/.exec(rest)
  if (!match) return null
  let hour = Number(match[1])
  const minute = Number(match[2] ?? match[3] ?? 0)
  if (minute > 59) return null
  if (period) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (period === 'pm' ? 12 : 0)
  }
  if (hour > 23) return null
  return { hour, minute }
}

/** The locale's words for before and after noon, longest first, then the English letters. */
function dayPeriods(locale: string): Array<[string, 'am' | 'pm']> {
  const format = new Intl.DateTimeFormat(locale, { hour: 'numeric', hour12: true, timeZone: 'UTC' })
  const word = (hour: number) =>
    fold(
      format.formatToParts(new Date(Date.UTC(2000, 0, 1, hour))).find((p) => p.type === 'dayPeriod')?.value ??
        '',
    )
  const own: Array<[string, 'am' | 'pm']> = [
    [word(1), 'am'],
    [word(13), 'pm'],
  ]
  const english: Array<[string, 'am' | 'pm']> = [
    ['am', 'am'],
    ['pm', 'pm'],
    ['a', 'am'],
    ['p', 'pm'],
  ]
  return [...own.filter(([name]) => name), ...english].sort((x, y) => y[0].length - x[0].length)
}

/** `date` moved by days, months or years, kept inside the month it lands in. */
export function addTo(
  date: CalendarDate,
  amount: { days?: number; months?: number; years?: number },
): CalendarDate {
  if (amount.days) {
    const at = toUtc(date)
    at.setUTCDate(at.getUTCDate() + amount.days)
    return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() }
  }
  const months = date.year * 12 + (date.month - 1) + (amount.months ?? 0) + (amount.years ?? 0) * 12
  const year = Math.floor(months / 12)
  const month = (months % 12) + 1
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) }
}

/** 0 Sunday to 6 Saturday. */
export const weekday = (date: CalendarDate) => toUtc(date).getUTCDay()

export const sameDate = (a: CalendarDate | null, b: CalendarDate | null) =>
  a !== null && b !== null && a.year === b.year && a.month === b.month && a.day === b.day

export function today(): CalendarDate {
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
}
