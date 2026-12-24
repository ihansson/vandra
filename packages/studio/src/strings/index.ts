/**
 * The Studio's strings (spec section 14): every word the Studio shows comes
 * from a catalogue, so a project can show it in another language with
 * `defineStudio({ locale, strings })`. Only English ships.
 *
 * Words that come from the schema, such as type and field titles, are the
 * project's own and are shown as written.
 */
import {
  createStrings,
  type Message,
  type MessageValues,
  type Strings,
  uiStrings,
  useStrings,
} from '@vandracms/ui'
import { type ReactNode, useMemo } from 'react'
import { STUDIO_ENGLISH } from './en.js'

/**
 * Every built-in message in English, the Studio's and `@vandracms/ui`'s: the
 * names a translation gives, and the English it translates.
 */
export const studioStrings = { ...uiStrings, ...STUDIO_ENGLISH } as const

/** The name of a built-in Studio or `@vandracms/ui` message. */
export type StudioStringKey = keyof typeof studioStrings

/** Messages for a locale, keyed by the names of the built-in English ones (plus a plugin's own). */
export type StudioCatalogue = Partial<Record<StudioStringKey, Message>> & Readonly<Record<string, Message>>

const ENGLISH: Readonly<Record<StudioStringKey, Message>> = studioStrings

export { ENGLISH }

/** The message for a built-in name; `rich` lets a value be a React element. */
export interface Translate {
  (key: StudioStringKey, values?: MessageValues): string
  rich(key: StudioStringKey, values: Readonly<Record<string, ReactNode>>): ReactNode
}

/** The Studio in English, for code outside React and for tests. */
export const englishStrings: Strings = createStrings('en', { en: ENGLISH })

/** `t` for a set of strings, typed to the built-in names. */
export function translator(strings: Strings): Translate {
  return Object.assign((key: StudioStringKey, values?: MessageValues) => strings.t(key, values), {
    rich: strings.rich,
  })
}

/** The `t` of the strings the Studio is drawn with. */
export function useT(): Translate {
  const strings = useStrings()
  return useMemo(() => translator(strings), [strings])
}
