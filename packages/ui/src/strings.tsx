/**
 * UI strings: every word a Vandra screen shows comes from a catalogue keyed
 * by name, so the Studio and its plugins can be shown in another language.
 *
 * A catalogue maps a key to a message. A message is a string with
 * `{name}` placeholders, or an object of plural forms chosen by the
 * `count` value with `Intl.PluralRules` (`one`, `other`, and `zero`,
 * `two`, `few`, `many` where a language has them). Numbers are formatted
 * for the locale. `rich` puts React elements in a message, for a link in
 * the middle of a sentence.
 *
 * Only English ships. A message missing from a translation falls back to
 * the English one, and a key no catalogue knows is shown as the key, so a
 * missing word is visible rather than blank.
 */
import { createContext, Fragment, type ReactNode, useContext, useMemo } from 'react'

/** Plural forms, chosen by the `count` value. `other` is required. */
export interface PluralMessage {
  zero?: string
  one?: string
  two?: string
  few?: string
  many?: string
  other: string
}

export type Message = string | PluralMessage

/** Messages keyed by name, for one locale. */
export type Catalogue = Readonly<Record<string, Message>>

/** Catalogues keyed by locale (a BCP 47 tag, such as `en`, `sv` or `pt-BR`). */
export type Catalogues = Readonly<Record<string, Catalogue>>

export type MessageValues = Readonly<Record<string, string | number>>

export interface Strings {
  /** The locale the messages are in, also used for dates and numbers. */
  readonly locale: string
  /** The message for a key, with its placeholders filled in. */
  t(key: string, values?: MessageValues): string
  /** As `t`, but a value may be a React element, such as a link inside a sentence. */
  rich(key: string, values: Readonly<Record<string, ReactNode>>): ReactNode
  /** Whether any catalogue has the key. */
  has(key: string): boolean
  /** A date, a time or both, in the locale's way. */
  date(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string
  number(value: number, options?: Intl.NumberFormatOptions): string
  /** "a, b and c" in the locale's way. */
  list(items: readonly string[], type?: 'conjunction' | 'disjunction' | 'unit'): string
}

/** The English strings of `@vandracms/ui`'s own components. */
export const uiStrings = {
  'ui.close': 'Close',
  'ui.dismiss': 'Dismiss',
  'ui.notifications': 'Notifications',
  'ui.chosen': 'Chosen',
  'ui.choose': 'Choose…',
  'ui.search': 'Search…',
  'ui.nothingFound': 'Nothing found.',
  'ui.showOptions': 'Show options',
  'ui.decrease': 'Decrease',
  'ui.increase': 'Increase',
  'ui.date.time': 'time',
  'ui.date.pick': 'Choose a date for',
  'ui.date.calendar': 'Calendar',
  'ui.date.previousMonth': 'Previous month',
  'ui.date.nextMonth': 'Next month',
  'ui.date.today': 'Today',
  'ui.date.notDate': 'Not a date. Write it like {example}.',
  'ui.date.notTime': 'Not a time. Write it like {example}.',
  'ui.resizePane': 'Resize {pane}',
  'ui.hidePane': 'Hide {pane}',
  'ui.showPane': 'Show {pane}',
  'ui.resizePreview': 'Resize preview',
  'ui.palette': 'Command palette',
  'ui.palette.placeholder': 'Type a command or search',
  'ui.palette.results': 'Results',
  'ui.palette.empty': 'Nothing matches “{query}”.',
  'ui.state.draft': 'Draft',
  'ui.state.changed': 'Published, with unpublished changes',
  'ui.state.published': 'Published',
  'ui.scheme.system': 'Colour scheme: system. Switch to light',
  'ui.scheme.light': 'Colour scheme: light. Switch to dark',
  'ui.scheme.dark': 'Colour scheme: dark. Switch to system',
  'ui.density.compact': 'Density: compact. Switch to comfortable',
  'ui.density.comfortable': 'Density: comfortable. Switch to compact',
} as const satisfies Catalogue

export type UiStringKey = keyof typeof uiStrings

/** The locale the catalogues fall back to, and the only one Vandra ships. */
export const FALLBACK_LOCALE = 'en'

/** A tag in its canonical case (`pt-br` becomes `pt-BR`), or an error when it is not BCP 47. */
export function canonicalLocale(tag: string): string {
  const [canonical] = Intl.getCanonicalLocales(tag)
  if (!canonical) throw new RangeError(`"${tag}" is not a locale.`)
  return canonical
}

/**
 * The locales whose catalogues serve a locale, most specific first:
 * `pt-BR` reads `pt-BR`, then `pt`, then English.
 */
export function localeChain(locale: string): string[] {
  const chain: string[] = []
  const parts = canonicalLocale(locale).split('-')
  for (let length = parts.length; length > 0; length--) chain.push(parts.slice(0, length).join('-'))
  if (!chain.includes(FALLBACK_LOCALE)) chain.push(FALLBACK_LOCALE)
  return chain
}

/** The placeholder names a message uses, in every plural form. */
export function placeholders(message: Message): Set<string> {
  const names = new Set<string>()
  const forms = typeof message === 'string' ? [message] : Object.values(message)
  for (const form of forms)
    for (const match of (form ?? '').matchAll(/\{(\w+)\}/g)) names.add(match[1] as string)
  return names
}

function isMessage(value: unknown): value is Message {
  if (typeof value === 'string') return true
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const forms = Object.entries(value)
  return (
    typeof (value as PluralMessage).other === 'string' &&
    forms.every(
      ([form, text]) =>
        ['zero', 'one', 'two', 'few', 'many', 'other'].includes(form) && typeof text === 'string',
    )
  )
}

/**
 * Check catalogues keyed by locale and return them with canonical locale
 * tags. `where` names the config they came from in an error.
 */
export function checkCatalogues(value: unknown, where: string): Record<string, Catalogue> {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${where}: strings must be an object keyed by locale, such as { sv: { ... } }.`)
  const result: Record<string, Catalogue> = {}
  for (const [tag, catalogue] of Object.entries(value)) {
    let locale: string
    try {
      locale = canonicalLocale(tag)
    } catch {
      throw new Error(
        `${where}: "${tag}" in strings is not a locale. Use a BCP 47 tag, such as "sv" or "pt-BR".`,
      )
    }
    if (typeof catalogue !== 'object' || catalogue === null || Array.isArray(catalogue))
      throw new Error(`${where}: strings.${tag} must be an object of messages keyed by name.`)
    for (const [key, message] of Object.entries(catalogue))
      if (!isMessage(message))
        throw new Error(
          `${where}: strings.${tag}["${key}"] must be a string, or plural forms such as { one: "1 draft", other: "{count} drafts" }.`,
        )
    result[locale] = { ...result[locale], ...(catalogue as Catalogue) }
  }
  return result
}

/**
 * Catalogues merged in order, later ones winning per key and per locale:
 * the built-in English first, then plugins, then the project's own.
 */
export function mergeCatalogues(...sets: readonly Catalogues[]): Record<string, Catalogue> {
  const merged: Record<string, Record<string, Message>> = {}
  for (const set of sets)
    for (const [locale, catalogue] of Object.entries(set))
      merged[locale] = { ...merged[locale], ...catalogue }
  return merged
}

const ACCENTED: Record<string, string> = {
  a: 'á',
  e: 'é',
  i: 'í',
  o: 'ó',
  u: 'ú',
  A: 'Á',
  E: 'É',
  I: 'Í',
  O: 'Ó',
  U: 'Ú',
}

/**
 * A pseudo-translation of a catalogue: every message in ⟦ ⟧ with its vowels
 * accented and its placeholders kept. Shown with it, any plain word on a
 * screen is one that does not come from a catalogue.
 */
export function pseudoCatalogue(catalogue: Catalogue): Record<string, Message> {
  const pseudo = (text: string) =>
    `⟦${text
      .split(/(\{\w+\})/)
      .map((part) =>
        part.startsWith('{') ? part : part.replace(/[aeiouAEIOU]/g, (letter) => ACCENTED[letter] ?? letter),
      )
      .join('')}⟧`
  const result: Record<string, Message> = {}
  for (const [key, message] of Object.entries(catalogue))
    result[key] =
      typeof message === 'string'
        ? pseudo(message)
        : (Object.fromEntries(
            Object.entries(message).map(([form, text]) => [form, pseudo(text)]),
          ) as unknown as PluralMessage)
  return result
}

const warnedKeys = new Set<string>()

/** Strings for one locale, read from catalogues keyed by locale. */
const cataloguesOf = new WeakMap<Strings, Catalogues>()

export function createStrings(locale: string, catalogues: Catalogues): Strings {
  const chain = localeChain(locale)
  const lookup = (key: string): Message | undefined => {
    for (const tag of chain) {
      const message = catalogues[tag]?.[key]
      if (message !== undefined) return message
    }
    return undefined
  }
  const plurals = new Intl.PluralRules(locale)
  const numbers = new Intl.NumberFormat(locale)

  const pick = (key: string, count: unknown): string => {
    const message = lookup(key)
    if (message === undefined) {
      if (!warnedKeys.has(key)) {
        warnedKeys.add(key)
        console.warn(`Vandra: no message for "${key}".`)
      }
      return key
    }
    if (typeof message === 'string') return message
    const n = typeof count === 'number' ? count : Number(count)
    if (n === 0 && message.zero !== undefined) return message.zero
    return message[plurals.select(Number.isFinite(n) ? n : 0)] ?? message.other
  }
  const show = (value: string | number) => (typeof value === 'number' ? numbers.format(value) : value)

  const strings: Strings = {
    locale,
    t(key, values) {
      const text = pick(key, values?.count)
      if (!values) return text
      return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
        const value = values[name]
        return value === undefined ? whole : show(value)
      })
    },
    rich(key, values) {
      const text = pick(key, values.count)
      const parts: ReactNode[] = []
      let last = 0
      for (const match of text.matchAll(/\{(\w+)\}/g)) {
        const index = match.index ?? 0
        if (index > last) parts.push(text.slice(last, index))
        const value = values[match[1] as string]
        parts.push(value === undefined ? match[0] : typeof value === 'number' ? show(value) : value)
        last = index + match[0].length
      }
      if (last < text.length) parts.push(text.slice(last))
      // The parts of one message never move, so their places are their keys.
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)
    },
    has: (key) => lookup(key) !== undefined,
    date(value, options = { dateStyle: 'medium', timeStyle: 'short' }) {
      const date = value instanceof Date ? value : new Date(value)
      return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(locale, options)
    },
    number: (value, options) => (options ? value.toLocaleString(locale, options) : numbers.format(value)),
    list: (items, type = 'conjunction') => new Intl.ListFormat(locale, { type }).format(items),
  }
  cataloguesOf.set(strings, catalogues)
  return strings
}

/**
 * The same strings with `english` underneath: a key nothing else gives is
 * taken from it. A plugin's components use this, so they speak English
 * even where no Studio has merged the plugin's catalogue in.
 */
export function withEnglish(strings: Strings, english: Catalogue): Strings {
  const keys = Object.keys(english)
  if (keys.every((key) => strings.has(key))) return strings
  const catalogues = cataloguesOf.get(strings) ?? {}
  const base = catalogues[FALLBACK_LOCALE] ?? {}
  return createStrings(strings.locale, { ...catalogues, [FALLBACK_LOCALE]: { ...english, ...base } })
}

const DEFAULT_STRINGS = createStrings(FALLBACK_LOCALE, { [FALLBACK_LOCALE]: uiStrings })

const StringsContext = createContext<Strings>(DEFAULT_STRINGS)

/** Give the screens below their strings. Without one, `@vandracms/ui`'s components speak English. */
export function StringsProvider({ value, children }: { value: Strings; children?: ReactNode }) {
  return <StringsContext.Provider value={value}>{children}</StringsContext.Provider>
}

/**
 * The strings of the screen this is drawn in. A Studio plugin calls it for
 * its own keys, which start with the plugin's name.
 */
export function useStrings(english?: Catalogue): Strings {
  const strings = useContext(StringsContext)
  return useMemo(() => (english ? withEnglish(strings, english) : strings), [strings, english])
}
