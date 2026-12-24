/**
 * The words of the translation workflow, in English. A Studio translates
 * them under the same keys; outside a Studio the English shows.
 */
import { type Strings, useStrings } from '@vandracms/ui'

export const I18N_ENGLISH = {
  'i18n.title': 'Translations',
  'i18n.state.source': 'Source',
  'i18n.state.done': 'Up to date',
  'i18n.state.stale': 'Out of date',
  'i18n.state.partial': 'Incomplete',
  'i18n.state.missing': 'Missing',
  'i18n.emptyFields': { one: '{count} empty', other: '{count} empty' },
  'i18n.unpublished': 'Has unpublished changes',
  'i18n.items': { one: '{count} item', other: '{count} items' },
  'i18n.empty': 'Empty',
  'i18n.nothing': 'Nothing to translate',
  'i18n.nothing.oneLocale':
    'The schema has one locale. Add more under locales in the schema to translate content.',
  'i18n.nothing.noTypes': 'No type is localised, and no type has localised fields.',
  'i18n.nothing.type': 'This type is not localised, and has no localised fields.',
  'i18n.filter': 'Show',
  'i18n.filter.todo': 'Needs work',
  'i18n.filter.missing': 'Missing',
  'i18n.filter.stale': 'Out of date',
  'i18n.filter.all': 'Everything',
  'i18n.language': 'Language',
  'i18n.anyLanguage': 'Every language',
  'i18n.localeOption': '{language} ({code})',
  'i18n.count.missing': '{count} missing',
  'i18n.count.stale': '{count} out of date',
  'i18n.count.partial': '{count} incomplete',
  'i18n.count.allDone': 'all up to date',
  'i18n.summary': '{language}: {counts}',
  'i18n.readFailed': 'Translations could not be read',
  'i18n.readingDocuments': 'Reading documents…',
  'i18n.readingTranslations': 'Reading translations…',
  'i18n.reading': 'Reading…',
  'i18n.kind.document': 'a document per language',
  'i18n.kind.field': 'localised fields',
  'i18n.truncated': 'Only the first {count} documents are shown.',
  'i18n.noDocuments': 'No documents yet.',
  'i18n.nothingToDo': 'Nothing to do here.',
  'i18n.column.document': 'Document',
  'i18n.column.state': 'State',
  'i18n.column.emptyFields': 'Empty fields',
  'i18n.column.changed': 'Last changed',
  'i18n.translate': 'Translate',
  'i18n.thisDocument': 'This document',
  'i18n.open': 'Open',
  'i18n.createFailed': 'The translation was not created',
  'i18n.languages': 'Languages',
  'i18n.compareLanguage': 'Language to compare',
  'i18n.sideBySide': 'Side by side',
  'i18n.noSource':
    'There is no {language} version to translate from. Create one from the list of {typeLower} documents.',
  'i18n.noTarget': 'No {language} version yet',
  'i18n.translateInto': 'Translate into {language}',
  'i18n.startsAsCopy': 'It starts as a copy of the {language} version.',
  'i18n.versionsFailed': 'The versions could not be read',
  'i18n.stale': 'Out of date',
  'i18n.staleHelp': 'The {language} version changed after this translation did.',
  'i18n.compareHead': '{language} · {code}',
  'i18n.copySource': 'Copy source',
  'i18n.copySourceNamed': 'Copy the {language} {fieldLower}',
  'i18n.fieldIn': '{field} in {language}',
  'i18n.saving': 'Saving…',
  'i18n.notSaved': 'Not saved: {message}',
  'i18n.savedWith': 'Saved. {message}',
  'i18n.saved': 'Saved',
  'i18n.editInEditor': 'Edit in the editor',
} as const

export type I18nStringKey = keyof typeof I18N_ENGLISH

/** Words a message by its key. */
export type Say = (key: I18nStringKey, values?: Record<string, string | number>) => string

/** The Studio's strings in its locale, with this plugin's English under them. */
export function useI18nStrings(): { say: Say; strings: Strings } {
  const strings = useStrings(I18N_ENGLISH)
  return { say: strings.t, strings }
}

const displayNames = new Map<string, Intl.DisplayNames | undefined>()

/** `de` becomes `German`, or `Deutsch` in a German Studio. Unknown codes stay as they are. */
export function localeName(code: string, locale = 'en'): string {
  if (!displayNames.has(locale)) {
    try {
      displayNames.set(locale, new Intl.DisplayNames([locale], { type: 'language' }))
    } catch {
      displayNames.set(locale, undefined)
    }
  }
  try {
    const name = displayNames.get(locale)?.of(code)
    return name && name !== code ? name : code
  } catch {
    return code
  }
}
